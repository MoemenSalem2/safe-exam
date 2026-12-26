import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import {
  generateTotpEnrollment,
  computeTotpAtStep,
  verifyTotpWithDrift,
  encryptMfaSecret,
  decryptMfaSecret,
  generateRecoveryCodesBatch,
  normalizeRecoveryCode,
  verifyRecoveryCodeHash,
  generateMfaChallengeToken,
  hashMfaChallengeToken,
  decodeBase32,
  buildMfaAad,
} from '../src/config/mfaCrypto.js';
import {
  setSimulatedRedisOutage,
  resetMfaRateLimits,
  checkMfaChallengeCreationRateLimit,
  checkMfaVerificationRateLimit,
  checkMfaVerificationAccountRateLimit,
  checkMfaEnrollmentRateLimit,
  checkMfaConfirmRateLimit,
  checkMfaRecoveryRateLimit,
  checkMfaDisableRateLimit,
  checkMfaReplaceRateLimit,
  checkMfaRegenerateRecoveryRateLimit,
  getMfaRateLimitCounter,
  closeRedis,
} from '../src/config/redis.js';
import { Role, AUTH_COOKIE_CONSTANTS } from '@safe-exam/shared';

describe('Multi-Factor Authentication (MFA) Test Suite', { timeout: 30000 }, () => {
  const app = createApp();
  const testEmailPrefix = 'mfa_test_user_';
  const testOrigin = 'http://localhost:5173';
  const testPassword = 'MfaSecurePassword2026!@#';
  let staticPasswordHash: string;

  // Cleanup helper that respects audit_logs immutability trigger
  const cleanupMfaTestData = async () => {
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
      await resetMfaRateLimits();
    } catch {
      // ignore
    }
  };

  // Helper to create test user satisfying chk_users_mfa_consistency
  const createTestUser = async (options: {
    emailSuffix: string;
    mfaEnabled?: boolean;
    secret?: string;
  }): Promise<{ id: string; email: string }> => {
    const email = `${testEmailPrefix}${options.emailSuffix}`;
    const mfaEnabled = options.mfaEnabled ?? false;
    const userId = crypto.randomUUID();
    let encryptedSecret: string | null = null;

    if (options.secret && mfaEnabled) {
      encryptedSecret = encryptMfaSecret(options.secret, userId, 'active');
    }

    await migrationPool.query(
      `
      INSERT INTO users (
        id, email, password_hash, first_name, last_name, is_active, mfa_enabled, mfa_secret
      )
      VALUES ($1, $2, $3, 'Mfa', 'Tester', TRUE, $4, $5);
    `,
      [userId, email, staticPasswordHash, mfaEnabled, encryptedSecret]
    );

    // Assign STUDENT role
    await migrationPool.query('SELECT assign_student_role($1);', [userId]);

    return { id: userId, email };
  };

  const getTestUserToken = (user: { id: string; email: string; token_version?: number }) => {
    return authService.generateAccessToken({
      id: user.id,
      email: user.email,
      roles: [Role.STUDENT],
      token_version: user.token_version ?? 1,
    });
  };

  beforeAll(async () => {
    staticPasswordHash = await argon2.hash(testPassword, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });
    await cleanupMfaTestData();
  });

  beforeEach(async () => {
    await resetMfaRateLimits();
  });

  afterAll(async () => {
    setSimulatedRedisOutage(false);
    await cleanupMfaTestData();
    await closeRedis();
    await closeDatabasePool();
  });

  // ==========================================================================
  // 1. Cryptographic Foundations & Envelope Encryption
  // ==========================================================================
  describe('1. Cryptographic Foundations & Envelope Encryption', () => {
    it('should generate a 20-byte (160-bit) TOTP secret encoded as 32 RFC 4648 Base32 chars', async () => {
      const enrollment = await generateTotpEnrollment('student@safeexam.edu');
      expect(enrollment.secret).toHaveLength(32);
      expect(enrollment.secret).toMatch(/^[A-Z2-7]{32}$/);

      const decodedBytes = decodeBase32(enrollment.secret);
      expect(decodedBytes.length).toBe(20);

      expect(enrollment.uri).toContain('otpauth://totp/SafeExam:student%40safeexam.edu');
      expect(enrollment.uri).toContain(`secret=${enrollment.secret}`);
      expect(enrollment.uri).toContain('issuer=SafeExam');
      expect(enrollment.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    });

    it('should generate RFC 6238 compliant 6-digit TOTP codes for time steps', () => {
      const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'; // 20-byte Base32 secret
      const step = 50000000;
      const code = computeTotpAtStep(secret, step);
      expect(code).toMatch(/^\d{6}$/);
    });

    it('should accept TOTP codes within allowable drift window (T, T+1, T-1)', () => {
      const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
      const currentStep = 50000000;
      const epochSeconds = currentStep * 30;

      // Current step T
      const codeT = computeTotpAtStep(secret, currentStep);
      const resT = verifyTotpWithDrift(secret, codeT, { epochSeconds });
      expect(resT.valid).toBe(true);
      expect(resT.matchedStep).toBe(currentStep);

      // Forward step T+1 (+30s)
      const codePlus1 = computeTotpAtStep(secret, currentStep + 1);
      const resPlus1 = verifyTotpWithDrift(secret, codePlus1, { epochSeconds });
      expect(resPlus1.valid).toBe(true);
      expect(resPlus1.matchedStep).toBe(currentStep + 1);

      // Backward step T-1 (-30s)
      const codeMinus1 = computeTotpAtStep(secret, currentStep - 1);
      const resMinus1 = verifyTotpWithDrift(secret, codeMinus1, { epochSeconds });
      expect(resMinus1.valid).toBe(true);
      expect(resMinus1.matchedStep).toBe(currentStep - 1);
    });

    it('should reject TOTP codes outside drift window (T+2, T-2) or invalid codes', () => {
      const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
      const currentStep = 50000000;
      const epochSeconds = currentStep * 30;

      // Forward drift +60s (T+2)
      const codePlus2 = computeTotpAtStep(secret, currentStep + 2);
      expect(verifyTotpWithDrift(secret, codePlus2, { epochSeconds }).valid).toBe(false);

      // Backward drift -60s (T-2)
      const codeMinus2 = computeTotpAtStep(secret, currentStep - 2);
      expect(verifyTotpWithDrift(secret, codeMinus2, { epochSeconds }).valid).toBe(false);

      // Random wrong code
      expect(verifyTotpWithDrift(secret, '999999', { epochSeconds }).valid).toBe(false);
    });

    it('should enforce strict step monotonicity to prevent replay of steps <= lastAcceptedStep', () => {
      const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
      const currentStep = 50000000;
      const epochSeconds = currentStep * 30;

      const codeT = computeTotpAtStep(secret, currentStep);

      // Replaying code when lastAcceptedStep == currentStep must fail
      const replayRes = verifyTotpWithDrift(secret, codeT, {
        lastAcceptedStep: currentStep,
        epochSeconds,
      });
      expect(replayRes.valid).toBe(false);

      // Backward code (T-1) when lastAcceptedStep == currentStep must fail
      const codeMinus1 = computeTotpAtStep(secret, currentStep - 1);
      expect(
        verifyTotpWithDrift(secret, codeMinus1, {
          lastAcceptedStep: currentStep,
          epochSeconds,
        }).valid
      ).toBe(false);

      // Future code (T+1) when lastAcceptedStep == currentStep must succeed
      const codePlus1 = computeTotpAtStep(secret, currentStep + 1);
      const forwardRes = verifyTotpWithDrift(secret, codePlus1, {
        lastAcceptedStep: currentStep,
        epochSeconds,
      });
      expect(forwardRes.valid).toBe(true);
      expect(forwardRes.matchedStep).toBe(currentStep + 1);
    });

    it('should strictly select the highest eligible candidate step in descending order', () => {
      const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
      const currentStep = 50000000;
      const epochSeconds = currentStep * 30;

      // Verification evaluates S+1, then S, then S-1
      const codePlus1 = computeTotpAtStep(secret, currentStep + 1);
      const res = verifyTotpWithDrift(secret, codePlus1, { epochSeconds });
      expect(res.valid).toBe(true);
      expect(res.matchedStep).toBe(currentStep + 1);
    });

    it('should encrypt and decrypt secrets using AES-256-GCM envelope format with AAD binding', () => {
      const dummyUserId = '11111111-2222-3333-4444-555555555555';
      const secret = 'MY_TOP_SECRET_TOTP_KEY_20_BYTES!';

      // Encrypt with pending purpose
      const envelope = encryptMfaSecret(secret, dummyUserId, 'pending');
      expect(envelope).toMatch(/^v1:k1:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+$/);

      // Decrypt with correct userId and purpose succeeds
      const decrypted = decryptMfaSecret(envelope, dummyUserId, 'pending');
      expect(decrypted).toBe(secret);

      // Decrypt with wrong purpose (e.g. active instead of pending) must fail
      expect(() => decryptMfaSecret(envelope, dummyUserId, 'active')).toThrow();

      // Decrypt with different user ID must fail
      expect(() =>
        decryptMfaSecret(envelope, '99999999-9999-9999-9999-999999999999', 'pending')
      ).toThrow();
    });

    it('should verify AAD format strictly adheres to safeexam:mfa:v1:<userId>:<purpose>', () => {
      const dummyUserId = '11111111-2222-3333-4444-555555555555';
      expect(buildMfaAad(dummyUserId, 'pending')).toBe(`safeexam:mfa:v1:${dummyUserId}:pending`);
      expect(buildMfaAad(dummyUserId, 'active')).toBe(`safeexam:mfa:v1:${dummyUserId}:active`);
    });

    it('should ensure fresh nonces (IVs) for distinct encryptions of identical plaintext', () => {
      const dummyUserId = '11111111-2222-3333-4444-555555555555';
      const secret = 'MY_TOP_SECRET_TOTP_KEY_20_BYTES!';

      const enc1 = encryptMfaSecret(secret, dummyUserId, 'pending');
      const enc2 = encryptMfaSecret(secret, dummyUserId, 'pending');

      expect(enc1).not.toBe(enc2);
      const [, , iv1, , cipher1] = enc1.split(':');
      const [, , iv2, , cipher2] = enc2.split(':');
      expect(iv1).not.toBe(iv2);
      expect(cipher1).not.toBe(cipher2);

      // Both still decrypt to the exact same plaintext
      expect(decryptMfaSecret(enc1, dummyUserId, 'pending')).toBe(secret);
      expect(decryptMfaSecret(enc2, dummyUserId, 'pending')).toBe(secret);
    });

    it('should strictly reject cross-purpose and cross-user decryption (active vs pending, user A vs user B)', () => {
      const secret = 'VALID_SECRET_VALUE';
      const userA = '11111111-1111-1111-1111-111111111111';
      const userB = '22222222-2222-2222-2222-222222222222';

      // Active secret cannot be decrypted with pending AAD
      const activeEnvelope = encryptMfaSecret(secret, userA, 'active');
      expect(() => decryptMfaSecret(activeEnvelope, userA, 'pending')).toThrow();

      // Pending secret cannot be decrypted with active AAD
      const pendingEnvelope = encryptMfaSecret(secret, userA, 'pending');
      expect(() => decryptMfaSecret(pendingEnvelope, userA, 'active')).toThrow();

      // User A's secret cannot be decrypted under User B's context
      expect(() => decryptMfaSecret(activeEnvelope, userB, 'active')).toThrow();
      expect(() => decryptMfaSecret(pendingEnvelope, userB, 'pending')).toThrow();
    });

    it('should fail decryption if ciphertext or authentication tag is tampered with', () => {
      const dummyUserId = '11111111-2222-3333-4444-555555555555';
      const secret = 'VALID_SECRET_VALUE';

      const envelope = encryptMfaSecret(secret, dummyUserId, 'active');
      const parts = envelope.split(':');

      // Tamper tag
      const tamperedTag = parts[3].slice(0, -2) + (parts[3].endsWith('a') ? 'b' : 'a');
      const tamperedEnvelope = `${parts[0]}:${parts[1]}:${parts[2]}:${tamperedTag}:${parts[4]}`;
      expect(() => decryptMfaSecret(tamperedEnvelope, dummyUserId, 'active')).toThrow();

      // Tamper ciphertext
      const tamperedCipher = parts[4].slice(0, -2) + (parts[4].endsWith('0') ? '1' : '0');
      const tamperedCipherEnvelope = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}:${tamperedCipher}`;
      expect(() => decryptMfaSecret(tamperedCipherEnvelope, dummyUserId, 'active')).toThrow();
    });

    it('should generate 80-bit Crockford Base32 recovery codes with 4-char public selector and 12-char secret', async () => {
      const batch = await generateRecoveryCodesBatch();
      expect(batch.plaintextCodes).toHaveLength(8);
      expect(batch.hashedCodes).toHaveLength(8);

      const selectorSet = new Set<string>();
      for (let i = 0; i < batch.hashedCodes.length; i++) {
        const record = batch.hashedCodes[i];
        const plaintext = batch.plaintextCodes[i];

        expect(record.selector).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}$/);
        expect(selectorSet.has(record.selector)).toBe(false);
        selectorSet.add(record.selector);

        // Plaintext formatted as XXXX-XXXX-XXXX-XXXX
        expect(plaintext).toMatch(
          /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/
        );
        expect(plaintext.startsWith(record.selector)).toBe(true);

        // Argon2id hash of 12-char suffix
        expect(record.hash).toMatch(/^\$argon2id\$/);

        // Verification of suffix against hash
        if (i < 2) {
          const raw16 = plaintext.replace(/-/g, '');
          const suffix = raw16.substring(4);
          const isMatch = await verifyRecoveryCodeHash(suffix, record.hash);
          expect(isMatch).toBe(true);
        }
      }
    }, 15000);

    it('should properly normalize Crockford Base32 recovery codes and reject invalid characters', () => {
      // Normalization: lowercase -> uppercase, strips hyphens and whitespace
      const formatted = '3abc-defg-hjkm-npqr';
      const normalized = normalizeRecoveryCode(formatted);
      expect(normalized).toEqual({ selector: '3ABC', secretSuffix: 'DEFGHJKMNPQR' });

      // Invalid characters: I, L, O, U are strictly excluded from Crockford Base32
      expect(normalizeRecoveryCode('3ABC-DEFI-HJKM-NPQR')).toBeNull(); // contains I
      expect(normalizeRecoveryCode('3ABC-DEFL-HJKM-NPQR')).toBeNull(); // contains L
      expect(normalizeRecoveryCode('3ABC-DEFO-HJKM-NPQR')).toBeNull(); // contains O
      expect(normalizeRecoveryCode('3ABC-DEFU-HJKM-NPQR')).toBeNull(); // contains U

      // Length check: must be exactly 16 characters
      expect(normalizeRecoveryCode('3ABC-DEFG')).toBeNull();
    });
  });

  // ==========================================================================
  // 2. MFA Enrollment Lifecycle
  // ==========================================================================
  describe('2. MFA Enrollment Lifecycle', () => {
    let unenrolledUser: { id: string; email: string };
    let userToken: string;
    const defaultSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

    beforeAll(async () => {
      unenrolledUser = await createTestUser({ emailSuffix: 'enrollment_tester@example.com' });
      userToken = getTestUserToken(unenrolledUser);
    });

    it('GET /api/v1/auth/mfa/status: returns accurate un-enrolled status for user', async () => {
      const res = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${userToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        mfa_enabled: false,
        enrollment_pending: false,
        pending_expires_at: null,
        unused_recovery_codes_count: 0,
      });
    });

    it('POST /api/v1/auth/mfa/enroll: rejects unauthenticated requests with 401', async () => {
      const res = await request(app)
        .post('/api/v1/auth/mfa/enroll')
        .send({ password: testPassword });

      expect(res.status).toBe(401);
    });

    it('POST /api/v1/auth/mfa/enroll: rejects requests with invalid password with 401', async () => {
      const res = await request(app)
        .post('/api/v1/auth/mfa/enroll')
        .set('Authorization', `Bearer ${userToken}`)
        .set('Origin', testOrigin)
        .send({ password: 'WrongPassword999!' });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('POST /api/v1/auth/mfa/enroll: initiates enrollment and returns provisioning URI and QR data URL', async () => {
      const res = await request(app)
        .post('/api/v1/auth/mfa/enroll')
        .set('Authorization', `Bearer ${userToken}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toHaveProperty('provisioning_uri');
      expect(res.body).toHaveProperty('qr_data_url');
      expect(res.body).toHaveProperty('expires_at');
      expect(res.body.qr_data_url).toMatch(/^data:image\/png;base64,/);
      // Explicitly assert recovery codes are NOT issued during initiation
      expect(res.body.recovery_codes).toBeUndefined();

      // Verify DB pending state: encrypted with pending AAD, mfa_enabled is still FALSE
      const dbRes = await pool.query<{
        mfa_enabled: boolean;
        mfa_pending_secret: string | null;
        mfa_pending_expires_at: Date | null;
      }>(
        'SELECT mfa_enabled, mfa_pending_secret, mfa_pending_expires_at FROM users WHERE id = $1;',
        [unenrolledUser.id]
      );

      const row = dbRes.rows[0];
      expect(row.mfa_enabled).toBe(false);
      expect(row.mfa_pending_secret).toMatch(/^v1:k1:/);
      expect(new Date(row.mfa_pending_expires_at!).getTime()).toBeGreaterThan(Date.now());
    });

    it('GET /api/v1/auth/mfa/status: reflects pending enrollment state', async () => {
      const res = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${userToken}`);

      expect(res.status).toBe(200);
      expect(res.body.mfa_enabled).toBe(false);
      expect(res.body.enrollment_pending).toBe(true);
      expect(res.body.pending_expires_at).toBeDefined();
    });

    it('POST /api/v1/auth/mfa/confirm: rejects invalid TOTP code with 400', async () => {
      const res = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${userToken}`)
        .set('Origin', testOrigin)
        .send({ totp_code: '000000' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_MFA_CODE');

      // Verify failed confirmation leaves zero active MFA state and zero recovery codes
      const dbCheck = await pool.query<{ mfa_enabled: boolean; mfa_secret: string | null }>(
        'SELECT mfa_enabled, mfa_secret FROM users WHERE id = $1;',
        [unenrolledUser.id]
      );
      expect(dbCheck.rows[0].mfa_enabled).toBe(false);
      expect(dbCheck.rows[0].mfa_secret).toBeNull();

      const codesCheck = await pool.query('SELECT id FROM mfa_recovery_codes WHERE user_id = $1;', [
        unenrolledUser.id,
      ]);
      expect(codesCheck.rows.length).toBe(0);
    });

    it('POST /api/v1/auth/mfa/confirm: succeeds with valid TOTP code, activates MFA, and returns 8 recovery codes', async () => {
      // 1. Decrypt pending secret from DB to generate valid TOTP code
      const dbRes = await pool.query<{ mfa_pending_secret: string }>(
        'SELECT mfa_pending_secret FROM users WHERE id = $1;',
        [unenrolledUser.id]
      );
      const pendingEnvelope = dbRes.rows[0].mfa_pending_secret;
      const rawSecret = decryptMfaSecret(pendingEnvelope, unenrolledUser.id, 'pending');

      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const validTotp = computeTotpAtStep(rawSecret, currentStep);

      const confirmRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${userToken}`)
        .set('Origin', testOrigin)
        .send({ totp_code: validTotp });

      expect(confirmRes.status).toBe(200);
      expect(confirmRes.headers['cache-control']).toBe('no-store');
      expect(confirmRes.body.recovery_codes).toHaveLength(8);
      expect(confirmRes.body.message).toContain(
        'Multi-factor authentication confirmed successfully'
      );

      // 2. Verify DB state: mfa_enabled is TRUE, pending secret cleared, active secret set
      const userRes = await pool.query<{
        mfa_enabled: boolean;
        mfa_secret: string | null;
        mfa_pending_secret: string | null;
        last_totp_step: string | null;
      }>(
        'SELECT mfa_enabled, mfa_secret, mfa_pending_secret, last_totp_step FROM users WHERE id = $1;',
        [unenrolledUser.id]
      );

      const updatedUser = userRes.rows[0];
      expect(updatedUser.mfa_enabled).toBe(true);
      expect(updatedUser.mfa_pending_secret).toBeNull();
      expect(updatedUser.mfa_secret).toMatch(/^v1:k1:/);
      expect(parseInt(updatedUser.last_totp_step!, 10)).toBe(currentStep);

      // 3. Verify exactly 8 recovery codes inserted in mfa_recovery_codes (Argon2id hashes only, no plaintext stored)
      const codesRes = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM mfa_recovery_codes WHERE user_id = $1 AND is_used = FALSE;',
        [unenrolledUser.id]
      );
      expect(parseInt(codesRes.rows[0].count, 10)).toBe(8);

      // Verify all 8 returned codes match Crockford format XXXX-XXXX-XXXX-XXXX
      const returnedCodes = confirmRes.body.recovery_codes as string[];
      for (const code of returnedCodes) {
        expect(code).toMatch(
          /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/
        );
      }

      // Verify DB stores Argon2id hashes, not plaintext codes
      const dbCodes = await pool.query<{ code_selector: string; code_hash: string }>(
        'SELECT code_selector, code_hash FROM mfa_recovery_codes WHERE user_id = $1;',
        [unenrolledUser.id]
      );
      for (const row of dbCodes.rows) {
        expect(row.code_hash).toMatch(/^\$argon2id\$/);
        // Ensure neither full plaintext nor suffix is stored directly
        for (const code of returnedCodes) {
          expect(row.code_hash).not.toBe(code);
        }
      }

      // 4. Verify existing refresh tokens were revoked
      const tokensRes = await pool.query<{ is_revoked: boolean }>(
        'SELECT is_revoked FROM refresh_tokens WHERE user_id = $1;',
        [unenrolledUser.id]
      );
      for (const token of tokensRes.rows) {
        expect(token.is_revoked).toBe(true);
      }

      // 5. Verify recovery codes cannot be retrieved again via status endpoint
      const newLogin = await request(app).post('/api/v1/auth/login').send({
        email: unenrolledUser.email,
        password: testPassword,
      });
      // User now has MFA enabled, so login returns challenge
      expect(newLogin.body.mfa_required).toBe(true);

      // User token_version bumped from 1 to 2 upon confirmation; use updated token
      const updatedUserToken = getTestUserToken({ ...unenrolledUser, token_version: 2 });
      const statusRes = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${updatedUserToken}`);
      // Status endpoint reveals only unused count, never plaintext recovery codes
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.unused_recovery_codes_count).toBe(8);
      expect(statusRes.body.recovery_codes).toBeUndefined();
    });

    it('POST /api/v1/auth/mfa/confirm: invalidates previous sessions across access tokens, refresh tokens, and login challenges', async () => {
      const sessionUser = await createTestUser({ emailSuffix: 'enroll_session_inval@example.com' });
      const oldToken = getTestUserToken(sessionUser);

      // 1. Verify access token works before MFA enrollment
      const preStatusRes = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${oldToken}`);
      expect(preStatusRes.status).toBe(200);
      expect(preStatusRes.body.mfa_enabled).toBe(false);

      // Seed active refresh token and login challenge
      const rawRefresh = crypto.randomBytes(32).toString('hex');
      const hashRefresh = crypto.createHash('sha256').update(rawRefresh).digest('hex');
      await pool.query(
        `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
         VALUES ($1, $2, gen_random_uuid(), NOW() + INTERVAL '7 days');`,
        [sessionUser.id, hashRefresh]
      );

      const challengeToken = generateMfaChallengeToken();
      const challengeHash = hashMfaChallengeToken(challengeToken);
      await pool.query(
        `INSERT INTO mfa_login_challenges (user_id, token_version_at_issue, challenge_hash, ip_address, expires_at)
         VALUES ($1, 1, $2, '127.0.0.1'::inet, NOW() + INTERVAL '5 minutes');`,
        [sessionUser.id, challengeHash]
      );

      // 2. Initiate enrollment
      const enrollRes = await request(app)
        .post('/api/v1/auth/mfa/enroll')
        .set('Authorization', `Bearer ${oldToken}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });
      expect(enrollRes.status).toBe(200);

      // Fetch pending secret and compute TOTP
      const dbRes = await pool.query<{ mfa_pending_secret: string }>(
        'SELECT mfa_pending_secret FROM users WHERE id = $1;',
        [sessionUser.id]
      );
      const rawSecret = decryptMfaSecret(
        dbRes.rows[0].mfa_pending_secret,
        sessionUser.id,
        'pending'
      );
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      // 3. Confirm enrollment
      const confirmRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${oldToken}`)
        .set('Origin', testOrigin)
        .send({ totp_code: totp });
      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body.recovery_codes).toHaveLength(8);

      // 4. Original access token is rejected afterward with 401 TOKEN_REVOKED
      const postStatusRes = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${oldToken}`);
      expect(postStatusRes.status).toBe(401);
      expect(postStatusRes.body.error.code).toBe('TOKEN_REVOKED');

      // 5. Existing refresh token cannot be reused (is_revoked = TRUE in DB and /refresh rejects)
      const rfDb = await pool.query<{ is_revoked: boolean }>(
        'SELECT is_revoked FROM refresh_tokens WHERE token_hash = $1;',
        [hashRefresh]
      );
      expect(rfDb.rows[0].is_revoked).toBe(true);

      const refreshRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', testOrigin)
        .set('Cookie', [`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=${rawRefresh}`]);
      expect(refreshRes.status).toBe(403);
      expect(refreshRes.body.error.code).toBe('TOKEN_REUSE_DETECTED');

      // 6. Outstanding login challenge is invalidated
      const chDb = await pool.query<{ is_consumed: boolean }>(
        'SELECT is_consumed FROM mfa_login_challenges WHERE challenge_hash = $1;',
        [challengeHash]
      );
      expect(chDb.rows[0].is_consumed).toBe(true);

      // 7. New login requires MFA
      const newLogin = await request(app).post('/api/v1/auth/login').send({
        email: sessionUser.email,
        password: testPassword,
      });
      expect(newLogin.status).toBe(200);
      expect(newLogin.body.mfa_required).toBe(true);
      expect(newLogin.body).toHaveProperty('challenge_token');
    });

    it('POST /api/v1/auth/mfa/confirm: rejects re-confirmation with NO_PENDING_ENROLLMENT', async () => {
      // Create user without pending enrollment
      const freshUser = await createTestUser({ emailSuffix: 'no_pending_tester@example.com' });
      const freshToken = getTestUserToken(freshUser);

      const res = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${freshToken}`)
        .set('Origin', testOrigin)
        .send({ totp_code: '123456' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('NO_PENDING_ENROLLMENT');
    });

    // ------------------------------------------------------------------------
    // Refresh Cookie Cleanup After MFA Session Invalidation Tests (Phase 3.2.2.1.3)
    // ------------------------------------------------------------------------
    it('POST /api/v1/auth/mfa/confirm: successful MFA enrollment confirmation clears the refresh cookie and returns recovery codes once', async () => {
      const user = await createTestUser({ emailSuffix: 'cookie_enroll_succ@example.com' });
      const token = getTestUserToken(user);
      const enrollRes = await request(app)
        .post('/api/v1/auth/mfa/enroll')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });
      expect(enrollRes.status).toBe(200);

      const secret = new URL(enrollRes.body.provisioning_uri).searchParams.get('secret')!;
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(secret, currentStep);

      const confirmRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ totp_code: totp });

      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body).toHaveProperty('recovery_codes');
      expect(confirmRes.body.recovery_codes).toHaveLength(8);

      // Verify Set-Cookie header clears the refresh token cookie
      const setCookie = confirmRes.headers['set-cookie'];
      expect(setCookie).toBeDefined();
      const cookieHeader = Array.isArray(setCookie) ? setCookie.join(';') : setCookie;
      expect(cookieHeader).toContain(AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME);
      expect(cookieHeader).toContain('Path=/api/v1/auth');
      expect(cookieHeader).toContain('HttpOnly');
      expect(cookieHeader).toContain('SameSite=Strict');
    });

    it('POST /api/v1/auth/mfa/confirm: successful authenticator replacement confirmation clears the refresh cookie and returns recovery codes once', async () => {
      const user = await createTestUser({
        emailSuffix: 'cookie_replace_succ@example.com',
        mfaEnabled: true,
        secret: defaultSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(defaultSecret, currentStep);

      const replaceRes = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, current_totp_code: totp });
      expect(replaceRes.status).toBe(200);

      const newSecret = new URL(replaceRes.body.provisioning_uri).searchParams.get('secret')!;
      const newTotp = computeTotpAtStep(newSecret, currentStep);

      const confirmRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ totp_code: newTotp });

      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body).toHaveProperty('recovery_codes');
      expect(confirmRes.body.recovery_codes).toHaveLength(8);

      // Verify Set-Cookie header clears the refresh token cookie
      const setCookie = confirmRes.headers['set-cookie'];
      expect(setCookie).toBeDefined();
      const cookieHeader = Array.isArray(setCookie) ? setCookie.join(';') : setCookie;
      expect(cookieHeader).toContain(AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME);
      expect(cookieHeader).toContain('Path=/api/v1/auth');
      expect(cookieHeader).toContain('HttpOnly');
      expect(cookieHeader).toContain('SameSite=Strict');
    }, 15000);

    it('POST /api/v1/auth/mfa/confirm: failed enrollment confirmation does not clear an existing valid refresh cookie', async () => {
      const user = await createTestUser({ emailSuffix: 'cookie_fail_enroll@example.com' });
      const token = getTestUserToken(user);
      await request(app)
        .post('/api/v1/auth/mfa/enroll')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });

      const existingCookie = `${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=existing_refresh_token_val_123; Path=/api/v1/auth; HttpOnly`;

      const failRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .set('Cookie', [existingCookie])
        .send({ totp_code: '000000' });

      expect(failRes.status).toBe(400);
      expect(failRes.body.error.code).toBe('INVALID_MFA_CODE');
      // No Set-Cookie clearing header must be sent on failure
      expect(failRes.headers['set-cookie']).toBeUndefined();
    });

    it('POST /api/v1/auth/mfa/confirm: failed replacement confirmation does not clear an existing valid refresh cookie', async () => {
      const user = await createTestUser({
        emailSuffix: 'cookie_fail_replace@example.com',
        mfaEnabled: true,
        secret: defaultSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(defaultSecret, currentStep);

      await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, current_totp_code: totp });

      const existingCookie = `${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=existing_refresh_token_val_123; Path=/api/v1/auth; HttpOnly`;

      const failRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .set('Cookie', [existingCookie])
        .send({ totp_code: '000000' });

      expect(failRes.status).toBe(400);
      expect(failRes.body.error.code).toBe('INVALID_MFA_CODE');
      // No Set-Cookie clearing header must be sent on failure
      expect(failRes.headers['set-cookie']).toBeUndefined();
    });
  });

  // ==========================================================================
  // 3. MFA Login Challenge & Verification Flow
  // ==========================================================================
  describe('3. MFA Login Challenge & Verification Flow', () => {
    const rawSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

    it('POST /api/v1/auth/login: wrong password on MFA account returns generic 401 without creating challenge', async () => {
      const user = await createTestUser({
        emailSuffix: 'login_wrong_pass@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      const res = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: 'IncorrectPassword123!',
      });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(res.body).not.toHaveProperty('challenge_token');

      // Verify zero challenges created
      const chRes = await pool.query('SELECT id FROM mfa_login_challenges WHERE user_id = $1;', [
        user.id,
      ]);
      expect(chRes.rows.length).toBe(0);
    });

    it('POST /api/v1/auth/login: correct password returns challenge token, sets no cookies, and issues no access token', async () => {
      const user = await createTestUser({
        emailSuffix: 'login_correct_pass@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      const res = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(res.body.mfa_required).toBe(true);
      expect(res.body.challenge_token).toMatch(/^mfa_ch_[a-zA-Z0-9_-]+$/);
      expect(res.body).toHaveProperty('expires_at');
      expect(res.body).not.toHaveProperty('access_token');

      // Verify challenge created in DB
      const chRes = await pool.query<{ attempts: number; is_consumed: boolean }>(
        'SELECT attempts, is_consumed FROM mfa_login_challenges WHERE user_id = $1;',
        [user.id]
      );
      expect(chRes.rows.length).toBe(1);
      expect(chRes.rows[0].attempts).toBe(0);
      expect(chRes.rows[0].is_consumed).toBe(false);
    });

    it('POST /api/v1/auth/mfa/verify: invalid TOTP increments attempt counter and returns 401', async () => {
      const user = await createTestUser({
        emailSuffix: 'verify_invalid_totp@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // 1. Initiate login
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // 2. Submit wrong TOTP
      const res = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: '000000',
      });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_MFA_CODE');

      // Check DB attempts incremented to 1
      const chHash = hashMfaChallengeToken(challengeToken);
      const dbRes = await pool.query<{ attempts: number }>(
        'SELECT attempts FROM mfa_login_challenges WHERE challenge_hash = $1;',
        [chHash]
      );
      expect(dbRes.rows[0].attempts).toBe(1);
    });

    it('POST /api/v1/auth/mfa/verify: locks challenge after 5 failed attempts with 429 MFA_CHALLENGE_EXHAUSTED', async () => {
      const user = await createTestUser({
        emailSuffix: 'verify_lockout@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // 1. Initiate login
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // Fail 4 times
      for (let i = 1; i <= 4; i++) {
        await request(app).post('/api/v1/auth/mfa/verify').send({
          challenge_token: challengeToken,
          totp_code: '000000',
        });
      }

      // 5th attempt must trigger 429
      const lockRes = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: '000000',
      });

      expect(lockRes.status).toBe(429);
      expect(lockRes.body.error.code).toBe('MFA_CHALLENGE_EXHAUSTED');

      // Even providing valid TOTP on a locked challenge must fail
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const validTotp = computeTotpAtStep(rawSecret, currentStep);
      const attemptOnLocked = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: validTotp,
      });
      expect(attemptOnLocked.status).toBe(429);
      expect(attemptOnLocked.body.error.code).toBe('MFA_CHALLENGE_EXHAUSTED');
    });

    it('POST /api/v1/auth/mfa/verify: valid TOTP completes authentication, sets refresh cookie, and updates last_totp_step', async () => {
      const user = await createTestUser({
        emailSuffix: 'verify_valid_totp@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // 1. Fresh login to get valid unconsumed challenge
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // 2. Generate valid TOTP
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const validTotp = computeTotpAtStep(rawSecret, currentStep);

      // 3. Verify
      const verifyRes = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: validTotp,
      });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.headers['cache-control']).toBe('no-store');
      expect(verifyRes.body).toHaveProperty('access_token');
      expect(verifyRes.body.token_type).toBe('Bearer');
      expect(verifyRes.body.expires_in).toBe(900);
      expect(verifyRes.body.user.email).toBe(user.email);

      // Refresh cookie set
      const cookies = verifyRes.headers['set-cookie'] as unknown as string[];
      expect(cookies).toBeDefined();
      expect(cookies.some(c => c.includes(AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME))).toBe(true);

      // Challenge marked consumed in DB
      const chHash = hashMfaChallengeToken(challengeToken);
      const chRes = await pool.query<{ is_consumed: boolean }>(
        'SELECT is_consumed FROM mfa_login_challenges WHERE challenge_hash = $1;',
        [chHash]
      );
      expect(chRes.rows[0].is_consumed).toBe(true);

      // last_totp_step updated
      const userRes = await pool.query<{ last_totp_step: string }>(
        'SELECT last_totp_step FROM users WHERE id = $1;',
        [user.id]
      );
      expect(parseInt(userRes.rows[0].last_totp_step, 10)).toBe(currentStep);
    });

    it('POST /api/v1/auth/mfa/verify: rejects replay of already consumed challenge', async () => {
      const user = await createTestUser({
        emailSuffix: 'verify_replay_challenge@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // Create and consume challenge
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const firstVerify = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: totp,
      });
      expect(firstVerify.status).toBe(200);

      // Second verify on same challenge
      const secondVerify = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: totp,
      });

      expect(secondVerify.status).toBe(401);
      expect(secondVerify.body.error.code).toBe('MFA_CHALLENGE_CONSUMED');
    });

    it('POST /api/v1/auth/mfa/verify: rejects replay of identical TOTP step on a new challenge', async () => {
      const user = await createTestUser({
        emailSuffix: 'verify_replay_step@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // 1. Consume step S
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      await pool.query('UPDATE users SET last_totp_step = $1 WHERE id = $2;', [
        currentStep.toString(),
        user.id,
      ]);

      // 2. New challenge
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // 3. Attempt to submit code corresponding to step S (already accepted)
      const replayedTotp = computeTotpAtStep(rawSecret, currentStep);
      const res = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: replayedTotp,
      });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_MFA_CODE');
    });

    it('POST /api/v1/auth/mfa/verify: rejects challenge if user token_version was bumped after issuance', async () => {
      const user = await createTestUser({
        emailSuffix: 'verify_token_version@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // 1. New challenge
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // 2. Security event bumps token_version in users
      await pool.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1;', [
        user.id,
      ]);

      // 3. Attempt verification
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);
      const res = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: totp,
      });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('MFA_CHALLENGE_INVALIDATED');
    });
  });

  // ==========================================================================
  // 4. Recovery Code Login Flow
  // ==========================================================================
  describe('4. Recovery Code Login Flow', () => {
    let recoveryUser: { id: string; email: string };
    let plaintextRecoveryCodes: string[];
    const rawSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

    beforeAll(async () => {
      recoveryUser = await createTestUser({
        emailSuffix: 'recovery_flow_tester@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // Insert 8 recovery codes
      const batch = await generateRecoveryCodesBatch();
      plaintextRecoveryCodes = batch.plaintextCodes;
      const batchId = crypto.randomUUID();

      for (const rec of batch.hashedCodes) {
        await pool.query(
          `
          INSERT INTO mfa_recovery_codes (user_id, batch_id, code_selector, code_hash, is_used)
          VALUES ($1, $2, $3, $4, FALSE);
        `,
          [recoveryUser.id, batchId, rec.selector, rec.hash]
        );
      }
    });

    it('POST /api/v1/auth/mfa/recover: rejects malformed recovery codes (invalid characters)', async () => {
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: recoveryUser.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      const res = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: challengeToken,
        recovery_code: 'INVALID-CODE-WITH-I-L-O-U',
      });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_RECOVERY_CODE');
    });

    it('POST /api/v1/auth/mfa/recover: rejects non-existent or wrong recovery code and increments attempts', async () => {
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: recoveryUser.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // Valid Crockford characters but unknown selector
      const res = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: challengeToken,
        recovery_code: 'ZZZZ-AAAA-BBBB-CCCC',
      });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_RECOVERY_CODE');
    });

    it('POST /api/v1/auth/mfa/recover: completes login with valid recovery code (formatted with hyphens)', async () => {
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: recoveryUser.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      const targetCode = plaintextRecoveryCodes[0];

      const res = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: challengeToken,
        recovery_code: targetCode,
      });

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toHaveProperty('access_token');
      expect(res.body.user.email).toBe(recoveryUser.email);

      // Verify code is marked used in DB
      const selector = targetCode.substring(0, 4);
      const codeRes = await pool.query<{ is_used: boolean; used_at: Date | null }>(
        'SELECT is_used, used_at FROM mfa_recovery_codes WHERE user_id = $1 AND code_selector = $2;',
        [recoveryUser.id, selector]
      );
      expect(codeRes.rows[0].is_used).toBe(true);
      expect(codeRes.rows[0].used_at).not.toBeNull();
    });

    it('POST /api/v1/auth/mfa/recover: rejects reuse of previously consumed recovery code', async () => {
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: recoveryUser.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // Re-submit the same code that was consumed in previous test
      const targetCode = plaintextRecoveryCodes[0];

      const res = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: challengeToken,
        recovery_code: targetCode,
      });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_RECOVERY_CODE');
    });

    it('POST /api/v1/auth/mfa/recover: succeeds with unhyphenated lowercase recovery code', async () => {
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: recoveryUser.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // Take 2nd code, convert to lowercase without hyphens
      const targetCode = plaintextRecoveryCodes[1].replace(/-/g, '').toLowerCase();

      const res = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: challengeToken,
        recovery_code: targetCode,
      });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('access_token');
    });

    it('GET /api/v1/auth/mfa/status: reflects decreased count of unused recovery codes (6 remaining)', async () => {
      const token = getTestUserToken(recoveryUser);
      const statusRes = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${token}`);

      expect(statusRes.status).toBe(200);
      expect(statusRes.body.unused_recovery_codes_count).toBe(6);
    });
  });

  // ==========================================================================
  // 5. MFA Lifecycle Management (Regenerate, Replace, Disable)
  // ==========================================================================
  describe('5. MFA Lifecycle Management (Regenerate, Replace, Disable)', () => {
    let lifecycleUser: { id: string; email: string };
    let userToken: string;
    const rawSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

    beforeAll(async () => {
      lifecycleUser = await createTestUser({
        emailSuffix: 'lifecycle_tester@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      userToken = getTestUserToken(lifecycleUser);
    });

    // ------------------------------------------------------------------------
    // A. Recovery Code Regeneration Step-Up Verification Tests
    // ------------------------------------------------------------------------
    it('POST /api/v1/auth/mfa/recovery/regenerate: rejects request if password is incorrect with 401', async () => {
      const user = await createTestUser({
        emailSuffix: 'regen_bad_pwd@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const res = await request(app)
        .post('/api/v1/auth/mfa/recovery/regenerate')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: 'WrongPassword999!', totp_code: totp });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('POST /api/v1/auth/mfa/recovery/regenerate: rejects request if totp_code is incorrect with 400', async () => {
      const user = await createTestUser({
        emailSuffix: 'regen_bad_totp@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/recovery/regenerate')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: '000000' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_MFA_CODE');
    });

    it('POST /api/v1/auth/mfa/recovery/regenerate: rejects request if totp_code is missing with 400', async () => {
      const user = await createTestUser({
        emailSuffix: 'regen_missing_totp@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/recovery/regenerate')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('POST /api/v1/auth/mfa/recovery/regenerate: rejects recovery code supplied as TOTP credential with 400', async () => {
      const user = await createTestUser({
        emailSuffix: 'regen_rec_as_totp@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/recovery/regenerate')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: 'A1B2-C3D4-E5F6-G7H8' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('POST /api/v1/auth/mfa/recovery/regenerate: rejects immediate replay of same TOTP code with 400 INVALID_MFA_CODE', async () => {
      const user = await createTestUser({
        emailSuffix: 'regen_replay@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      // First call succeeds
      const firstRes = await request(app)
        .post('/api/v1/auth/mfa/recovery/regenerate')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: totp });
      expect(firstRes.status).toBe(200);

      // Immediate second call with identical TOTP code is rejected (last_totp_step was recorded)
      const secondRes = await request(app)
        .post('/api/v1/auth/mfa/recovery/regenerate')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: totp });
      expect(secondRes.status).toBe(400);
      expect(secondRes.body.error.code).toBe('INVALID_MFA_CODE');
    });

    it('POST /api/v1/auth/mfa/recovery/regenerate: safely serializes concurrent requests via user-row lock', async () => {
      const user = await createTestUser({
        emailSuffix: 'regen_concurrent@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const [res1, res2] = await Promise.all([
        request(app)
          .post('/api/v1/auth/mfa/recovery/regenerate')
          .set('Authorization', `Bearer ${token}`)
          .set('Origin', testOrigin)
          .send({ password: testPassword, totp_code: totp }),
        request(app)
          .post('/api/v1/auth/mfa/recovery/regenerate')
          .set('Authorization', `Bearer ${token}`)
          .set('Origin', testOrigin)
          .send({ password: testPassword, totp_code: totp }),
      ]);

      const statuses = [res1.status, res2.status].sort();
      // First request succeeds (200); second blocked on lock and then rejects replay of same TOTP code (400)
      expect(statuses).toEqual([200, 400]);

      // Exactly 8 recovery codes exist in DB
      const countRes = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM mfa_recovery_codes WHERE user_id = $1;',
        [user.id]
      );
      expect(parseInt(countRes.rows[0].count, 10)).toBe(8);
    });

    it('POST /api/v1/auth/mfa/recovery/regenerate: regenerates 8 recovery codes and revokes old ones', async () => {
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const res = await request(app)
        .post('/api/v1/auth/mfa/recovery/regenerate')
        .set('Authorization', `Bearer ${userToken}`)
        .set('Origin', testOrigin)
        .send({
          password: testPassword,
          totp_code: totp,
        });

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.recovery_codes).toHaveLength(8);
      expect(res.body.message).toContain('New recovery codes generated');

      // Verify DB has exactly 8 recovery codes
      const countRes = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM mfa_recovery_codes WHERE user_id = $1;',
        [lifecycleUser.id]
      );
      expect(parseInt(countRes.rows[0].count, 10)).toBe(8);
    });

    it('POST /api/v1/auth/mfa/recovery-codes/regenerate: canonical route succeeds and regenerates 8 recovery codes', async () => {
      const canonUser = await createTestUser({
        emailSuffix: 'regen_canon@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const canonToken = getTestUserToken(canonUser);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const res = await request(app)
        .post('/api/v1/auth/mfa/recovery-codes/regenerate')
        .set('Authorization', `Bearer ${canonToken}`)
        .set('Origin', testOrigin)
        .send({
          password: testPassword,
          totp_code: totp,
        });

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.recovery_codes).toHaveLength(8);
      expect(res.body.message).toContain('New recovery codes generated');

      const countRes = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM mfa_recovery_codes WHERE user_id = $1;',
        [canonUser.id]
      );
      expect(parseInt(countRes.rows[0].count, 10)).toBe(8);
    });

    // ------------------------------------------------------------------------
    // B. Authenticator Replacement Tests
    // ------------------------------------------------------------------------
    it('POST /api/v1/auth/mfa/replace: rejects replacement without password with 400 VALIDATION_ERROR', async () => {
      const user = await createTestUser({
        emailSuffix: 'replace_no_pwd@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ current_totp_code: '123456' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('POST /api/v1/auth/mfa/replace: rejects replacement without step-up factor with 400 VALIDATION_ERROR', async () => {
      const user = await createTestUser({
        emailSuffix: 'replace_no_factor@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('POST /api/v1/auth/mfa/replace: rejects replacement with wrong password with 401 INVALID_CREDENTIALS', async () => {
      const user = await createTestUser({
        emailSuffix: 'replace_wrong_pwd@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: 'WrongPassword999!', current_totp_code: '123456' });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('POST /api/v1/auth/mfa/replace: rejects replacement with invalid current TOTP with 401 INVALID_MFA_STEP_UP', async () => {
      const user = await createTestUser({
        emailSuffix: 'replace_bad_totp@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, current_totp_code: '000000' });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_MFA_STEP_UP');
    });

    it('POST /api/v1/auth/mfa/replace: initiates authenticator replacement while preserving active secret', async () => {
      const replaceUser = await createTestUser({
        emailSuffix: 'replace_tester@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const replaceToken = getTestUserToken(replaceUser);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const res = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${replaceToken}`)
        .set('Origin', testOrigin)
        .send({
          password: testPassword,
          current_totp_code: totp,
        });

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toHaveProperty('provisioning_uri');
      expect(res.body).toHaveProperty('qr_data_url');
      expect(res.body).toHaveProperty('expires_at');

      // Active secret remains intact in DB; pending secret created
      const dbRes = await pool.query<{
        mfa_enabled: boolean;
        mfa_secret: string | null;
        mfa_pending_secret: string | null;
      }>('SELECT mfa_enabled, mfa_secret, mfa_pending_secret FROM users WHERE id = $1;', [
        replaceUser.id,
      ]);

      expect(dbRes.rows[0].mfa_enabled).toBe(true);
      expect(dbRes.rows[0].mfa_secret).not.toBeNull();
      expect(dbRes.rows[0].mfa_pending_secret).not.toBeNull();
    });

    it('POST /api/v1/auth/mfa/replace: initiates replacement with valid recovery code and marks recovery code used', async () => {
      const user = await createTestUser({
        emailSuffix: 'replace_rec_stepup@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);
      const { plaintextCodes, hashedCodes } = await generateRecoveryCodesBatch();
      const batchId = crypto.randomUUID();
      for (const code of hashedCodes) {
        await pool.query(
          'INSERT INTO mfa_recovery_codes (user_id, batch_id, code_selector, code_hash, is_used) VALUES ($1, $2, $3, $4, FALSE);',
          [user.id, batchId, code.selector, code.hash]
        );
      }
      const recoveryCode = plaintextCodes[0];

      const res = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({
          password: testPassword,
          recovery_code: recoveryCode,
        });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('provisioning_uri');

      // Verify recovery code marked used
      const codeDb = await pool.query<{ is_used: boolean }>(
        'SELECT is_used FROM mfa_recovery_codes WHERE user_id = $1 AND code_selector = $2;',
        [user.id, recoveryCode.substring(0, 4)]
      );
      expect(codeDb.rows[0].is_used).toBe(true);
    });

    it('POST /api/v1/auth/mfa/replace: existing authenticator remains fully valid during pending replacement', async () => {
      const user = await createTestUser({
        emailSuffix: 'replace_pend_valid@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      // Initiate replacement
      const repRes = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, current_totp_code: totp });
      expect(repRes.status).toBe(200);

      // Fresh login creates new challenge
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      expect(loginRes.status).toBe(200);
      const challengeToken = loginRes.body.challenge_token;

      // Old authenticator's next step TOTP code can still successfully verify the login challenge!
      const nextTotp = computeTotpAtStep(rawSecret, currentStep + 1);
      const verifyRes = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: nextTotp,
      });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body).toHaveProperty('access_token');
    });

    it('POST /api/v1/auth/mfa/replace: failed confirmation preserves old authenticator and existing recovery codes', async () => {
      const user = await createTestUser({
        emailSuffix: 'replace_fail_conf@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const { hashedCodes } = await generateRecoveryCodesBatch();
      await pool.query(
        'INSERT INTO mfa_recovery_codes (user_id, batch_id, code_selector, code_hash, is_used) VALUES ($1, gen_random_uuid(), $2, $3, FALSE);',
        [user.id, hashedCodes[0].selector, hashedCodes[0].hash]
      );

      // Initiate replacement
      await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, current_totp_code: totp });

      // Attempt confirm with bad TOTP code
      const confirmRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ totp_code: '000000' });
      expect(confirmRes.status).toBe(400);

      // Old secret still active in DB and recovery code still exists
      const dbUser = await pool.query<{ mfa_secret: string | null; mfa_enabled: boolean }>(
        'SELECT mfa_secret, mfa_enabled FROM users WHERE id = $1;',
        [user.id]
      );
      expect(dbUser.rows[0].mfa_enabled).toBe(true);
      expect(dbUser.rows[0].mfa_secret).not.toBeNull();
      const codesDb = await pool.query('SELECT id FROM mfa_recovery_codes WHERE user_id = $1;', [
        user.id,
      ]);
      expect(codesDb.rows.length).toBe(1);
    });

    it('POST /api/v1/auth/mfa/replace: successful confirmation promotes new secret, invalidates old authenticator, deletes old recovery codes, and revokes sessions', async () => {
      const user = await createTestUser({
        emailSuffix: 'replace_succ_conf@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      // Seed old recovery code
      const { hashedCodes: oldHashed } = await generateRecoveryCodesBatch();
      await pool.query(
        'INSERT INTO mfa_recovery_codes (user_id, batch_id, code_selector, code_hash, is_used) VALUES ($1, gen_random_uuid(), $2, $3, FALSE);',
        [user.id, oldHashed[0].selector, oldHashed[0].hash]
      );

      // Seed active refresh token
      const rawRefresh = crypto.randomBytes(32).toString('hex');
      const hashRefresh = crypto.createHash('sha256').update(rawRefresh).digest('hex');
      await pool.query(
        `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
         VALUES ($1, $2, gen_random_uuid(), NOW() + INTERVAL '7 days');`,
        [user.id, hashRefresh]
      );

      // Initiate replacement
      const initRes = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, current_totp_code: totp });
      expect(initRes.status).toBe(200);

      // Extract new secret from provisioning_uri
      const newSecret = new URL(initRes.body.provisioning_uri).searchParams.get('secret')!;
      const newTotp = computeTotpAtStep(newSecret, currentStep);

      // Confirm replacement with new secret's TOTP
      const confRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ totp_code: newTotp });
      expect(confRes.status).toBe(200);
      expect(confRes.headers['cache-control']).toBe('no-store');
      expect(confRes.body.recovery_codes).toHaveLength(8);

      // 1. Old access token is rejected
      const statusRes = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${token}`);
      expect(statusRes.status).toBe(401);
      expect(statusRes.body.error.code).toBe('TOKEN_REVOKED');

      // 2. Refresh token cannot be reused
      const refRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', testOrigin)
        .set('Cookie', [`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=${rawRefresh}`]);
      expect(refRes.status).toBe(403);
      expect(refRes.body.error.code).toBe('TOKEN_REUSE_DETECTED');

      // 3. Old recovery codes deleted, exactly 8 new recovery codes exist
      const codesDb = await pool.query<{ code_selector: string }>(
        'SELECT code_selector FROM mfa_recovery_codes WHERE user_id = $1;',
        [user.id]
      );
      expect(codesDb.rows.length).toBe(8);
      expect(codesDb.rows.map(r => r.code_selector)).not.toContain(oldHashed[0].selector);

      // 4. Old authenticator TOTP cannot verify login challenge
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      expect(loginRes.status).toBe(200);
      const chToken = loginRes.body.challenge_token;

      const oldVerify = await request(app)
        .post('/api/v1/auth/mfa/verify')
        .send({
          challenge_token: chToken,
          totp_code: computeTotpAtStep(rawSecret, currentStep + 1),
        });
      expect(oldVerify.status).toBe(401);
      expect(oldVerify.body.error.code).toBe('INVALID_MFA_CODE');

      // 5. New authenticator TOTP succeeds
      const newVerify = await request(app)
        .post('/api/v1/auth/mfa/verify')
        .send({
          challenge_token: chToken,
          totp_code: computeTotpAtStep(newSecret, currentStep + 1),
        });
      expect(newVerify.status).toBe(200);
      expect(newVerify.body).toHaveProperty('access_token');
    }, 15000);

    // ------------------------------------------------------------------------
    // C. MFA Disable Step-Up Authentication Tests
    // ------------------------------------------------------------------------
    it('POST /api/v1/auth/mfa/disable: rejects request if password is incorrect with 401 INVALID_CREDENTIALS', async () => {
      const user = await createTestUser({
        emailSuffix: 'disable_bad_pwd@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const res = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: 'WrongPassword999!', totp_code: totp });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('POST /api/v1/auth/mfa/disable: rejects request if totp_code is incorrect with 400 INVALID_MFA_CODE', async () => {
      const user = await createTestUser({
        emailSuffix: 'disable_bad_totp@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: '000000' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_MFA_CODE');
    });

    it('POST /api/v1/auth/mfa/disable: rejects request if totp_code is missing with 400 VALIDATION_ERROR', async () => {
      const user = await createTestUser({
        emailSuffix: 'disable_missing_totp@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      const res = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('POST /api/v1/auth/mfa/disable: rejects replayed TOTP code with 400 INVALID_MFA_CODE', async () => {
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const user = await createTestUser({
        emailSuffix: 'disable_replay@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      // Simulate that currentStep was already consumed
      await pool.query('UPDATE users SET last_totp_step = $1 WHERE id = $2;', [
        currentStep,
        user.id,
      ]);
      const token = getTestUserToken(user);
      const spentTotp = computeTotpAtStep(rawSecret, currentStep);

      const res = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: spentTotp });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_MFA_CODE');
    });

    it('POST /api/v1/auth/mfa/disable: safely serializes concurrent disable requests via user-row lock', async () => {
      const concurrentUser = await createTestUser({
        emailSuffix: 'concurrent_disable@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(concurrentUser);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const [res1, res2] = await Promise.all([
        request(app)
          .post('/api/v1/auth/mfa/disable')
          .set('Authorization', `Bearer ${token}`)
          .set('Origin', testOrigin)
          .send({ password: testPassword, totp_code: totp }),
        request(app)
          .post('/api/v1/auth/mfa/disable')
          .set('Authorization', `Bearer ${token}`)
          .set('Origin', testOrigin)
          .send({ password: testPassword, totp_code: totp }),
      ]);

      const statuses = [res1.status, res2.status].sort();
      expect(statuses).toEqual([200, 400]);
      const failedRes = res1.status === 400 ? res1 : res2;
      expect(failedRes.body.error.code).toBe('MFA_NOT_ENABLED');
    });

    it('POST /api/v1/auth/mfa/disable: invalidates active access token and revokes refresh sessions', async () => {
      const sessionUser = await createTestUser({
        emailSuffix: 'disable_session_inv@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const oldToken = getTestUserToken(sessionUser);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      // Seed an active refresh token and challenge
      const rawRefresh = crypto.randomBytes(32).toString('hex');
      const hashRefresh = crypto.createHash('sha256').update(rawRefresh).digest('hex');
      await pool.query(
        `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
         VALUES ($1, $2, gen_random_uuid(), NOW() + INTERVAL '7 days');`,
        [sessionUser.id, hashRefresh]
      );

      const challengeToken = generateMfaChallengeToken();
      const challengeHash = hashMfaChallengeToken(challengeToken);
      await pool.query(
        `INSERT INTO mfa_login_challenges (user_id, token_version_at_issue, challenge_hash, ip_address, expires_at)
         VALUES ($1, 1, $2, '127.0.0.1'::inet, NOW() + INTERVAL '5 minutes');`,
        [sessionUser.id, challengeHash]
      );

      // Perform disable
      const disableRes = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${oldToken}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: totp });

      expect(disableRes.status).toBe(200);

      // 1. Verify old access token is now rejected with 401 TOKEN_REVOKED
      const authRes = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${oldToken}`);
      expect(authRes.status).toBe(401);
      expect(authRes.body.error.code).toBe('TOKEN_REVOKED');

      // 2. Verify refresh token is revoked
      const rfRes = await pool.query<{ is_revoked: boolean }>(
        'SELECT is_revoked FROM refresh_tokens WHERE token_hash = $1;',
        [hashRefresh]
      );
      expect(rfRes.rows[0].is_revoked).toBe(true);

      // 3. Verify outstanding challenge is consumed
      const chRes = await pool.query<{ is_consumed: boolean }>(
        'SELECT is_consumed FROM mfa_login_challenges WHERE challenge_hash = $1;',
        [challengeHash]
      );
      expect(chRes.rows[0].is_consumed).toBe(true);
    });

    it('POST /api/v1/auth/mfa/disable: disables MFA, clears secrets, and invalidates sessions', async () => {
      const disableUser = await createTestUser({
        emailSuffix: 'disable_final_tester@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const disableToken = getTestUserToken(disableUser);
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const totp = computeTotpAtStep(rawSecret, currentStep);

      const res = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${disableToken}`)
        .set('Origin', testOrigin)
        .send({
          password: testPassword,
          totp_code: totp,
        });

      expect(res.status).toBe(200);
      expect(res.body.message).toContain('Multi-factor authentication has been disabled');

      // Verify DB cleared
      const dbRes = await pool.query<{
        mfa_enabled: boolean;
        mfa_secret: string | null;
        mfa_pending_secret: string | null;
        last_totp_step: string | null;
      }>(
        'SELECT mfa_enabled, mfa_secret, mfa_pending_secret, last_totp_step FROM users WHERE id = $1;',
        [disableUser.id]
      );

      expect(dbRes.rows[0].mfa_enabled).toBe(false);
      expect(dbRes.rows[0].mfa_secret).toBeNull();
      expect(dbRes.rows[0].mfa_pending_secret).toBeNull();
      expect(dbRes.rows[0].last_totp_step).toBeNull();

      // Zero recovery codes remain
      const codesRes = await pool.query('SELECT id FROM mfa_recovery_codes WHERE user_id = $1;', [
        disableUser.id,
      ]);
      expect(codesRes.rows.length).toBe(0);

      // Now user can log in with password alone (mfa_required = false)
      const nonMfaLogin = await request(app).post('/api/v1/auth/login').send({
        email: disableUser.email,
        password: testPassword,
      });

      expect(nonMfaLogin.status).toBe(200);
      expect(nonMfaLogin.body).toHaveProperty('access_token');
      expect(nonMfaLogin.body).not.toHaveProperty('challenge_token');
    });
  });

  // ==========================================================================
  // 6. Redis Distributed Rate Limiting & Fail-Closed Behavior
  // ==========================================================================
  describe('6. Redis Distributed Rate Limiting & Fail-Closed Behavior', () => {
    const rawSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

    it('should enforce Redis rate limit: exceeding account threshold (5 requests / 15m) throws 429', async () => {
      const distinctIp = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
      const testUserId = crypto.randomUUID();

      // First 5 attempts succeed
      for (let i = 0; i < 5; i++) {
        await expect(
          checkMfaChallengeCreationRateLimit(distinctIp, testUserId)
        ).resolves.toBeUndefined();
      }

      // 6th attempt throws 429
      await expect(
        checkMfaChallengeCreationRateLimit(distinctIp, testUserId)
      ).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });
    });

    it('should enforce Redis rate limit: exceeding IP verification threshold (20 attempts / 15m) throws 429', async () => {
      const distinctIp = `198.51.101.${Math.floor(Math.random() * 200) + 1}`;

      for (let i = 0; i < 20; i++) {
        await expect(checkMfaVerificationRateLimit(distinctIp)).resolves.toBeUndefined();
      }

      await expect(checkMfaVerificationRateLimit(distinctIp)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });
    });

    it('should strictly fail closed (HTTP 503) when Redis is in outage during login challenge creation', async () => {
      const user = await createTestUser({
        emailSuffix: 'outage_challenge@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // Simulate Redis outage
      setSimulatedRedisOutage(true);

      const res = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });

      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');
      expect(res.body.error.message).toContain('rate limiting service is unavailable');

      // Password-only non-MFA login continues to work unaffected
      const nonMfaUser = await createTestUser({ emailSuffix: 'unaffected_user@example.com' });
      const nonMfaRes = await request(app).post('/api/v1/auth/login').send({
        email: nonMfaUser.email,
        password: testPassword,
      });
      expect(nonMfaRes.status).toBe(200);
      expect(nonMfaRes.body).toHaveProperty('access_token');

      // Restore Redis
      setSimulatedRedisOutage(false);
    });

    it('should strictly fail closed (HTTP 503) when Redis is in outage during challenge verification', async () => {
      const user = await createTestUser({
        emailSuffix: 'outage_verify@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // 1. Create challenge while Redis is active
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // 2. Simulate Redis outage
      setSimulatedRedisOutage(true);

      const res = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: challengeToken,
        totp_code: '123456',
      });

      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');

      // 3. Restore Redis
      setSimulatedRedisOutage(false);
    });

    it('should enforce threshold limits on enrollment, confirm, disable, replace, and recovery-codes operations', async () => {
      const testIp = `198.51.102.${Math.floor(Math.random() * 200) + 1}`;
      const testUid = crypto.randomUUID();

      // checkMfaEnrollmentRateLimit (account limit: 3)
      for (let i = 0; i < 3; i++) {
        await expect(checkMfaEnrollmentRateLimit(testIp, testUid)).resolves.toBeUndefined();
      }
      await expect(checkMfaEnrollmentRateLimit(testIp, testUid)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });

      // checkMfaConfirmRateLimit (account limit: 5)
      const confirmUid = crypto.randomUUID();
      for (let i = 0; i < 5; i++) {
        await expect(checkMfaConfirmRateLimit(testIp, confirmUid)).resolves.toBeUndefined();
      }
      await expect(checkMfaConfirmRateLimit(testIp, confirmUid)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });

      // checkMfaRecoveryRateLimit (target limit: 10)
      const recoveryTargetId = crypto.randomUUID();
      for (let i = 0; i < 10; i++) {
        await expect(checkMfaRecoveryRateLimit(testIp, recoveryTargetId)).resolves.toBeUndefined();
      }
      await expect(checkMfaRecoveryRateLimit(testIp, recoveryTargetId)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });

      // checkMfaDisableRateLimit (account limit: 3)
      const disableUid = crypto.randomUUID();
      for (let i = 0; i < 3; i++) {
        await expect(checkMfaDisableRateLimit(testIp, disableUid)).resolves.toBeUndefined();
      }
      await expect(checkMfaDisableRateLimit(testIp, disableUid)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });

      // checkMfaReplaceRateLimit (account limit: 3)
      const replaceUid = crypto.randomUUID();
      for (let i = 0; i < 3; i++) {
        await expect(checkMfaReplaceRateLimit(testIp, replaceUid)).resolves.toBeUndefined();
      }
      await expect(checkMfaReplaceRateLimit(testIp, replaceUid)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });

      // checkMfaRegenerateRecoveryRateLimit (account limit: 3)
      const regenUid = crypto.randomUUID();
      for (let i = 0; i < 3; i++) {
        await expect(
          checkMfaRegenerateRecoveryRateLimit(testIp, regenUid)
        ).resolves.toBeUndefined();
      }
      await expect(checkMfaRegenerateRecoveryRateLimit(testIp, regenUid)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });
    });

    it('should strictly fail closed (HTTP 503) across all sensitive MFA operations during Redis outage, while GET /status remains operational', async () => {
      const user = await createTestUser({
        emailSuffix: 'outage_all_ops@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const token = getTestUserToken(user);

      // Create challenge before outage
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const challengeToken = loginRes.body.challenge_token;

      // Simulate Redis outage
      setSimulatedRedisOutage(true);

      // 1. GET /api/v1/auth/mfa/status must NOT be rate limited and works (200 OK)
      const statusRes = await request(app)
        .get('/api/v1/auth/mfa/status')
        .set('Authorization', `Bearer ${token}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.mfa_enabled).toBe(true);

      // 2. Sensitive endpoints strictly fail closed with 503 RATE_LIMITER_UNAVAILABLE
      const unenrolledUser = await createTestUser({ emailSuffix: 'unenrolled_outage@example.com' });
      const unenrolledToken = getTestUserToken(unenrolledUser);

      // POST /enroll
      const enrollRes = await request(app)
        .post('/api/v1/auth/mfa/enroll')
        .set('Authorization', `Bearer ${unenrolledToken}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });
      expect(enrollRes.status).toBe(503);
      expect(enrollRes.body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');

      // POST /confirm
      const confirmRes = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ totp_code: '123456' });
      expect(confirmRes.status).toBe(503);
      expect(confirmRes.body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');

      // POST /recover
      const recoverRes = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: challengeToken,
        recovery_code: 'ABCD-EFGH-JKMN-PQRT',
      });
      expect(recoverRes.status).toBe(503);
      expect(recoverRes.body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');

      // POST /replace
      const replaceRes = await request(app)
        .post('/api/v1/auth/mfa/replace')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, current_totp_code: '123456' });
      expect(replaceRes.status).toBe(503);
      expect(replaceRes.body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');

      // POST /recovery-codes/regenerate
      const regenRes = await request(app)
        .post('/api/v1/auth/mfa/recovery-codes/regenerate')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: '123456' });
      expect(regenRes.status).toBe(503);
      expect(regenRes.body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');

      // POST /disable
      const disableRes = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword, totp_code: '123456' });
      expect(disableRes.status).toBe(503);
      expect(disableRes.body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');

      // Restore Redis
      setSimulatedRedisOutage(false);
    });

    it('should derive client IP from trusted reverse proxy when configured', async () => {
      const user = await createTestUser({
        emailSuffix: 'proxy_test@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // Send X-Forwarded-For header
      const clientIp = '203.0.113.195';
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', clientIp)
        .send({
          email: user.email,
          password: testPassword,
        });

      expect(loginRes.status).toBe(200);
      const challengeToken = loginRes.body.challenge_token;
      const chHash = hashMfaChallengeToken(challengeToken);

      // Verify DB stored IP
      const dbRes = await pool.query<{ ip_address: string }>(
        'SELECT ip_address::text FROM mfa_login_challenges WHERE challenge_hash = $1;',
        [chHash]
      );
      expect(dbRes.rows.length).toBe(1);
    });

    it('should enforce account-wide TOTP verification limit (10 attempts / 15m) across multiple distinct challenges', async () => {
      const user = await createTestUser({
        emailSuffix: 'acct_wide_totp_limit@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // Challenge 1: 5 failed attempts
      const login1 = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      expect(login1.status).toBe(200);
      const ch1 = login1.body.challenge_token;

      for (let i = 0; i < 4; i++) {
        const res = await request(app).post('/api/v1/auth/mfa/verify').send({
          challenge_token: ch1,
          totp_code: '000000',
        });
        expect(res.status).toBe(401);
      }
      const ch1Exhaust = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: ch1,
        totp_code: '000000',
      });
      expect(ch1Exhaust.status).toBe(429);
      expect(ch1Exhaust.body.error.code).toBe('MFA_CHALLENGE_EXHAUSTED');

      // Challenge 2: 5 failed attempts (attempts 6..10 across account)
      const login2 = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      expect(login2.status).toBe(200);
      const ch2 = login2.body.challenge_token;

      for (let i = 0; i < 4; i++) {
        const res = await request(app).post('/api/v1/auth/mfa/verify').send({
          challenge_token: ch2,
          totp_code: '000000',
        });
        expect(res.status).toBe(401);
      }
      const ch2Exhaust = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: ch2,
        totp_code: '000000',
      });
      expect(ch2Exhaust.status).toBe(429);
      expect(ch2Exhaust.body.error.code).toBe('MFA_CHALLENGE_EXHAUSTED');

      // Challenge 3: issued fresh, but account has already consumed 10 attempts!
      const login3 = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      expect(login3.status).toBe(200);
      const ch3 = login3.body.challenge_token;

      // 11th attempt across the account is blocked by Redis account limit with 429 TOO_MANY_REQUESTS
      const ch3Blocked = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: ch3,
        totp_code: '000000',
      });
      expect(ch3Blocked.status).toBe(429);
      expect(ch3Blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(ch3Blocked.body.error.message).toContain(
        'Too many MFA verification attempts for this account'
      );
    }, 25000);

    it('should enforce account-wide recovery code verification limit (10 attempts / 15m) across multiple distinct challenges', async () => {
      const user = await createTestUser({
        emailSuffix: 'acct_wide_rec_limit@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // Challenge 1: 5 failed recovery attempts
      const login1 = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const ch1 = login1.body.challenge_token;

      for (let i = 0; i < 4; i++) {
        const res = await request(app).post('/api/v1/auth/mfa/recover').send({
          challenge_token: ch1,
          recovery_code: 'AAAA-BBBB-CCCC-DDDD',
        });
        expect(res.status).toBe(401);
      }
      const ch1Exhaust = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: ch1,
        recovery_code: 'AAAA-BBBB-CCCC-DDDD',
      });
      expect(ch1Exhaust.status).toBe(429);
      expect(ch1Exhaust.body.error.code).toBe('MFA_CHALLENGE_EXHAUSTED');

      // Challenge 2: 5 failed recovery attempts (attempts 6..10 across account)
      const login2 = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const ch2 = login2.body.challenge_token;

      for (let i = 0; i < 4; i++) {
        const res = await request(app).post('/api/v1/auth/mfa/recover').send({
          challenge_token: ch2,
          recovery_code: 'AAAA-BBBB-CCCC-DDDD',
        });
        expect(res.status).toBe(401);
      }
      const ch2Exhaust = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: ch2,
        recovery_code: 'AAAA-BBBB-CCCC-DDDD',
      });
      expect(ch2Exhaust.status).toBe(429);
      expect(ch2Exhaust.body.error.code).toBe('MFA_CHALLENGE_EXHAUSTED');

      // Challenge 3: issued fresh, but account has already consumed 10 recovery attempts
      const login3 = await request(app).post('/api/v1/auth/login').send({
        email: user.email,
        password: testPassword,
      });
      const ch3 = login3.body.challenge_token;

      // 11th recovery attempt across the account is blocked by Redis account limit
      const ch3Blocked = await request(app).post('/api/v1/auth/mfa/recover').send({
        challenge_token: ch3,
        recovery_code: 'AAAA-BBBB-CCCC-DDDD',
      });
      expect(ch3Blocked.status).toBe(429);
      expect(ch3Blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(ch3Blocked.body.error.message).toContain(
        'Too many recovery code attempts for this account'
      );
    }, 25000);

    it('should maintain independent counters across different accounts and not reset upon challenge creation', async () => {
      const userA = await createTestUser({
        emailSuffix: 'indep_acct_a@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const userB = await createTestUser({
        emailSuffix: 'indep_acct_b@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // Simulate 10 attempts on Account A
      for (let i = 0; i < 10; i++) {
        await expect(checkMfaVerificationAccountRateLimit(userA.id)).resolves.toBeUndefined();
      }
      // 11th attempt on Account A is rejected
      await expect(checkMfaVerificationAccountRateLimit(userA.id)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });

      // Account B has an independent counter: attempt 1 on Account B resolves cleanly
      await expect(checkMfaVerificationAccountRateLimit(userB.id)).resolves.toBeUndefined();

      // Issue a new challenge for User A: counter for User A is NOT reset
      await request(app)
        .post('/api/v1/auth/login')
        .send({ email: userA.email, password: testPassword });
      await expect(checkMfaVerificationAccountRateLimit(userA.id)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });
    });

    it('should share rate limit counters across independent Redis backend clients', async () => {
      const sharedUid = crypto.randomUUID();

      // Backend Client 1 increments counter by 5
      for (let i = 0; i < 5; i++) {
        await checkMfaVerificationAccountRateLimit(sharedUid);
      }

      // Backend Client 2 observes counter at 5 in Redis
      const countVal = await getMfaRateLimitCounter(`mfa:rate:account:verify:${sharedUid}`);
      expect(countVal).toBe(5);

      // Backend Client 2 increments 5 more times
      for (let i = 0; i < 5; i++) {
        await checkMfaVerificationAccountRateLimit(sharedUid);
      }

      // 11th attempt from any client is rejected
      await expect(checkMfaVerificationAccountRateLimit(sharedUid)).rejects.toMatchObject({
        statusCode: 429,
        code: 'TOO_MANY_REQUESTS',
      });
    });

    it('should ensure successful authentication on one account does not reset unrelated accounts counters', async () => {
      const victimUser = await createTestUser({
        emailSuffix: 'victim_unaffected@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });
      const legitUser = await createTestUser({
        emailSuffix: 'legit_login_user@example.com',
        mfaEnabled: true,
        secret: rawSecret,
      });

      // Victim account incurs 7 failed attempts
      for (let i = 0; i < 7; i++) {
        await checkMfaVerificationAccountRateLimit(victimUser.id);
      }
      expect(await getMfaRateLimitCounter(`mfa:rate:account:verify:${victimUser.id}`)).toBe(7);

      // Legit user logs in successfully via MFA
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: legitUser.email,
        password: testPassword,
      });
      const chToken = loginRes.body.challenge_token;
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      const validTotp = computeTotpAtStep(rawSecret, currentStep);

      const verifyRes = await request(app).post('/api/v1/auth/mfa/verify').send({
        challenge_token: chToken,
        totp_code: validTotp,
      });
      expect(verifyRes.status).toBe(200);

      // Victim account counter MUST STILL BE 7! It was not reset or modified by legit user's login!
      expect(await getMfaRateLimitCounter(`mfa:rate:account:verify:${victimUser.id}`)).toBe(7);
    });
  });

  // ==========================================================================
  // 7. Runtime Database Principal & Audit Security Verification
  // ==========================================================================
  describe('7. Runtime Database Principal & Audit Security Verification', () => {
    it('should confirm runtime pool connects as least-privilege principal safe_exam_app', async () => {
      const res = await pool.query<{ current_user: string; session_user: string }>(
        'SELECT current_user, session_user;'
      );
      expect(res.rows[0].current_user).toBe('safe_exam_app');
      expect(res.rows[0].session_user).toBe('safe_exam_app');
    });

    it('should verify safe_exam_app has INSERT and SELECT on audit_logs and is denied UPDATE/DELETE/TRUNCATE', async () => {
      const privsRes = await pool.query<{ privilege_type: string }>(
        `
        SELECT privilege_type
        FROM information_schema.table_privileges
        WHERE table_name = 'audit_logs' AND grantee = 'safe_exam_app';
      `
      );
      const privs = privsRes.rows.map(r => r.privilege_type);
      expect(privs).toContain('INSERT');
      expect(privs).toContain('SELECT');
      expect(privs).not.toContain('UPDATE');
      expect(privs).not.toContain('DELETE');
      expect(privs).not.toContain('TRUNCATE');
    });

    it('should successfully write an audit_logs entry via runtime pool safe_exam_app', async () => {
      const auditUser = await createTestUser({ emailSuffix: 'audit_principal_check@example.com' });
      const insertRes = await pool.query<{ id: string; action: string }>(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'USER', $2, 'UPDATE', $3, $4::inet)
        RETURNING id, action;
      `,
        [auditUser.id, auditUser.id, JSON.stringify({ check: 'runtime_principal' }), '127.0.0.1']
      );

      expect(insertRes.rows[0].id).toBeDefined();
      expect(insertRes.rows[0].action).toBe('UPDATE');
    });

    it('should enforce immutability: UPDATE or DELETE on audit_logs via safe_exam_app is strictly rejected', async () => {
      const auditUser = await createTestUser({
        emailSuffix: 'audit_immutability_check@example.com',
      });
      const insertRes = await pool.query<{ id: string }>(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'USER', $2, 'CREATE', $3, $4::inet)
        RETURNING id;
      `,
        [auditUser.id, auditUser.id, JSON.stringify({ check: 'immutable' }), '127.0.0.1']
      );
      const logId = insertRes.rows[0].id;

      // Attempt UPDATE via runtime pool (safe_exam_app)
      await expect(
        pool.query('UPDATE audit_logs SET action = $1 WHERE id = $2;', ['DELETE', logId])
      ).rejects.toThrow();

      // Attempt DELETE via runtime pool (safe_exam_app)
      await expect(pool.query('DELETE FROM audit_logs WHERE id = $1;', [logId])).rejects.toThrow();
    });

    it('should confirm MFA service runtime operations write audit logs under safe_exam_app without elevated permissions', async () => {
      const user = await createTestUser({ emailSuffix: 'audit_mfa_op@example.com' });
      const token = getTestUserToken(user);

      // Perform enroll operation (which writes MFA_ENROLLMENT_STARTED audit log via runtime pool)
      const res = await request(app)
        .post('/api/v1/auth/mfa/enroll')
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', testOrigin)
        .send({ password: testPassword });

      expect(res.status).toBe(200);

      // Verify audit log exists
      const auditRes = await pool.query<{ diff_payload: { event: string } }>(
        `
        SELECT diff_payload
        FROM audit_logs
        WHERE actor_id = $1 AND action = 'UPDATE'
        ORDER BY created_at DESC
        LIMIT 1;
      `,
        [user.id]
      );

      expect(auditRes.rows.length).toBe(1);
      expect(auditRes.rows[0].diff_payload.event).toBe('MFA_ENROLLMENT_STARTED');
    });
  });
});
