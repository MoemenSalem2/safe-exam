import crypto from 'crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { Pool, PoolClient } from 'pg';
import { pool } from '../../config/database.js';
import { env } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import { Role, AuthUser, MfaStatusResponse } from '@safe-exam/shared';
import {
  generateTotpEnrollment,
  verifyTotpWithDrift,
  encryptMfaSecret,
  decryptMfaSecret,
  generateRecoveryCodesBatch,
  normalizeRecoveryCode,
  verifyRecoveryCodeHash,
  hashMfaChallengeToken,
} from '../../config/mfaCrypto.js';
import {
  checkMfaEnrollmentRateLimit,
  checkMfaConfirmRateLimit,
  checkMfaVerificationRateLimit,
  checkMfaVerificationAccountRateLimit,
  checkMfaRecoveryRateLimit,
  checkMfaRecoveryAccountRateLimit,
  resetAccountVerificationRateLimit,
  resetAccountRecoveryRateLimit,
  checkMfaDisableRateLimit,
  checkMfaReplaceRateLimit,
  checkMfaRegenerateRecoveryRateLimit,
} from '../../config/redis.js';

export interface MfaLoginSuccessResult {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: AuthUser;
}

export class MfaService {
  /**
   * Helper to write an immutable audit log entry within an optional existing transaction client
   */
  private async writeAuditLog(
    actorId: string,
    action: 'CREATE' | 'UPDATE' | 'DELETE',
    diffPayload: Record<string, unknown>,
    ipAddress = '127.0.0.1',
    client: Pool | PoolClient = pool
  ): Promise<void> {
    try {
      await client.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'USER', $2, $3, $4, $5::inet);
      `,
        [actorId, actorId, action, JSON.stringify(diffPayload), ipAddress]
      );
    } catch (err: unknown) {
      // eslint-disable-next-line no-console
      console.warn(
        'Failed to persist audit log entry:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  /**
   * Returns current MFA configuration status for an authenticated user (zero secrets leaked)
   */
  async getStatus(userId: string): Promise<MfaStatusResponse> {
    const userRes = await pool.query<{
      mfa_enabled: boolean;
      mfa_pending_secret: string | null;
      mfa_pending_expires_at: Date | null;
    }>(
      `
      SELECT mfa_enabled, mfa_pending_secret, mfa_pending_expires_at
      FROM users
      WHERE id = $1;
    `,
      [userId]
    );

    if (userRes.rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User record not found');
    }

    const user = userRes.rows[0];
    const isPending =
      Boolean(user.mfa_pending_secret) &&
      Boolean(user.mfa_pending_expires_at) &&
      new Date(user.mfa_pending_expires_at!) > new Date();

    const recoveryRes = await pool.query<{ count: string }>(
      `
      SELECT COUNT(*)::text AS count
      FROM mfa_recovery_codes
      WHERE user_id = $1 AND is_used = FALSE;
    `,
      [userId]
    );

    const unusedCount = parseInt(recoveryRes.rows[0]?.count || '0', 10);

    return {
      mfa_enabled: user.mfa_enabled,
      enrollment_pending: isPending,
      pending_expires_at: isPending ? user.mfa_pending_expires_at?.toISOString() : null,
      unused_recovery_codes_count: unusedCount,
    };
  }

  /**
   * Initiates MFA enrollment by verifying password, generating a 20-byte TOTP secret,
   * encrypting it with pending AAD, and returning the provisioning URI and QR data URL.
   */
  async initiateEnrollment(
    userId: string,
    password: string,
    ip = '127.0.0.1'
  ): Promise<{ provisioning_uri: string; qr_data_url: string; expires_at: string }> {
    await checkMfaEnrollmentRateLimit(ip, userId);

    const userRes = await pool.query<{
      id: string;
      email: string;
      password_hash: string | null;
      is_active: boolean;
      mfa_enabled: boolean;
    }>(
      `
      SELECT id, email, password_hash, is_active, mfa_enabled
      FROM users
      WHERE id = $1;
    `,
      [userId]
    );

    if (userRes.rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User record not found');
    }

    const user = userRes.rows[0];

    if (!user.is_active || user.password_hash === null) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Account is inactive');
    }

    // Password re-entry required
    const isPasswordValid = await argon2.verify(user.password_hash, password);
    if (!isPasswordValid) {
      throw new AppError(
        401,
        'INVALID_CREDENTIALS',
        'Invalid password. Re-authentication required for MFA setup.'
      );
    }

    if (user.mfa_enabled) {
      throw new AppError(
        409,
        'MFA_ALREADY_ENABLED',
        'MFA is already active on this account. Use the authenticator replacement endpoint to change devices.'
      );
    }

    // Generate fresh 20-byte TOTP secret and QR code
    const enrollment = await generateTotpEnrollment(user.email);

    // Encrypt secret with purpose: pending
    const encryptedPendingSecret = encryptMfaSecret(enrollment.secret, user.id, 'pending');

    // Persist pending enrollment (15-minute expiration)
    const updateRes = await pool.query<{ mfa_pending_expires_at: Date }>(
      `
      UPDATE users
      SET mfa_pending_secret = $1,
          mfa_pending_expires_at = NOW() + INTERVAL '15 minutes'
      WHERE id = $2
      RETURNING mfa_pending_expires_at;
    `,
      [encryptedPendingSecret, user.id]
    );

    const expiresAt = updateRes.rows[0].mfa_pending_expires_at.toISOString();

    await this.writeAuditLog(user.id, 'UPDATE', { event: 'MFA_ENROLLMENT_STARTED' }, ip);

    return {
      provisioning_uri: enrollment.uri,
      qr_data_url: enrollment.qrDataUrl,
      expires_at: expiresAt,
    };
  }

  /**
   * Confirms pending MFA enrollment:
   * - Decrypts pending secret with pending AAD
   * - Verifies supplied TOTP code
   * - Re-encrypts secret with fresh nonce and active AAD
   * - Sets mfa_enabled = TRUE, clears pending state, records last_totp_step
   * - Generates initial 8 recovery codes
   * - Increments token_version and invalidates existing sessions
   */
  async confirmEnrollment(
    userId: string,
    totpCode: string,
    ip = '127.0.0.1'
  ): Promise<{ recovery_codes: string[]; message: string }> {
    await checkMfaConfirmRateLimit(ip, userId);

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const userRes = await client.query<{
        id: string;
        is_active: boolean;
        mfa_enabled: boolean;
        mfa_pending_secret: string | null;
        mfa_pending_expires_at: Date | null;
        last_totp_step: string | null;
        token_version: string;
      }>(
        `
        SELECT id, is_active, mfa_enabled, mfa_pending_secret, mfa_pending_expires_at, last_totp_step, token_version
        FROM users
        WHERE id = $1
        FOR UPDATE;
      `,
        [userId]
      );

      if (userRes.rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
      }

      const user = userRes.rows[0];

      if (!user.is_active) {
        throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is inactive');
      }

      if (!user.mfa_pending_secret || !user.mfa_pending_expires_at) {
        throw new AppError(
          400,
          'NO_PENDING_ENROLLMENT',
          'No pending MFA enrollment found for this account'
        );
      }

      if (new Date(user.mfa_pending_expires_at) <= new Date()) {
        throw new AppError(
          400,
          'MFA_ENROLLMENT_EXPIRED',
          'MFA enrollment session has expired. Please initiate setup again.'
        );
      }

      // Decrypt pending secret
      const plaintextSecret = decryptMfaSecret(user.mfa_pending_secret, user.id, 'pending');

      // Verify TOTP with ±1 step drift
      const verifyResult = verifyTotpWithDrift(plaintextSecret, totpCode);

      if (!verifyResult.valid || verifyResult.matchedStep === undefined) {
        throw new AppError(
          400,
          'INVALID_MFA_CODE',
          'Invalid or replayed verification code. Please check your authenticator clock.'
        );
      }

      // Re-encrypt with fresh nonce and purpose: active
      const encryptedActiveSecret = encryptMfaSecret(plaintextSecret, user.id, 'active');

      // Generate 8 single-use Crockford Base32 recovery codes (80 bits entropy)
      const { plaintextCodes, hashedCodes } = await generateRecoveryCodesBatch();
      const batchId = crypto.randomUUID();

      // Invalidate any prior recovery codes (e.g. from previous enrollment/replacement)
      await client.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1;', [user.id]);

      for (const code of hashedCodes) {
        await client.query(
          `
          INSERT INTO mfa_recovery_codes (user_id, batch_id, code_selector, code_hash, is_used)
          VALUES ($1, $2, $3, $4, FALSE);
        `,
          [user.id, batchId, code.selector, code.hash]
        );
      }

      // Promote secret, enable MFA, and bump token_version
      await client.query(
        `
        UPDATE users
        SET mfa_enabled = TRUE,
            mfa_secret = $1,
            mfa_pending_secret = NULL,
            mfa_pending_expires_at = NULL,
            last_totp_step = $2,
            token_version = token_version + 1,
            updated_at = NOW()
        WHERE id = $3;
      `,
        [encryptedActiveSecret, verifyResult.matchedStep, user.id]
      );

      // Invalidate outstanding MFA login challenges
      await client.query(
        `
        UPDATE mfa_login_challenges
        SET is_consumed = TRUE,
            consumed_at = NOW()
        WHERE user_id = $1 AND is_consumed = FALSE;
      `,
        [user.id]
      );

      // Revoke existing refresh sessions
      await client.query(
        `
        UPDATE refresh_tokens
        SET is_revoked = TRUE
        WHERE user_id = $1 AND is_revoked = FALSE;
      `,
        [user.id]
      );

      // Audit confirmation
      await this.writeAuditLog(
        user.id,
        'UPDATE',
        { event: 'MFA_ENROLLMENT_CONFIRMED', recovery_codes_count: 8 },
        ip,
        client
      );

      await client.query('COMMIT');

      return {
        recovery_codes: plaintextCodes,
        message:
          'Multi-factor authentication confirmed successfully. Please save your recovery codes.',
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Completes login challenge verification via TOTP.
   * Atomically verifies challenge, decrypts active secret, prevents step replay,
   * updates failure counter on bad attempts, and issues tokens on success.
   */
  async verifyLoginChallenge(
    challengeToken: string,
    totpCode: string,
    ip = '127.0.0.1',
    _userAgent?: string
  ): Promise<MfaLoginSuccessResult> {
    const challengeHash = hashMfaChallengeToken(challengeToken);
    // Rate limit verification requests by IP (20 / 15m) and Challenge (5 / 15m)
    await checkMfaVerificationRateLimit(ip, challengeHash);

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const queryRes = await client.query<{
        challenge_id: string;
        attempts: number;
        max_attempts: number;
        is_consumed: boolean;
        expires_at: Date;
        token_version_at_issue: string;
        user_id: string;
        email: string;
        first_name: string;
        last_name: string;
        is_active: boolean;
        mfa_enabled: boolean;
        current_token_version: string;
        mfa_secret: string | null;
        last_totp_step: string | null;
        recording_exempt: boolean;
        user_created_at: Date;
      }>(
        `
        SELECT 
            c.id AS challenge_id,
            c.attempts,
            c.max_attempts,
            c.is_consumed,
            c.expires_at,
            c.token_version_at_issue,
            u.id AS user_id,
            u.email,
            u.first_name,
            u.last_name,
            u.is_active,
            u.mfa_enabled,
            u.token_version AS current_token_version,
            u.mfa_secret,
            u.last_totp_step,
            u.recording_exempt,
            u.created_at AS user_created_at
        FROM public.mfa_login_challenges c
        JOIN public.users u ON u.id = c.user_id
        WHERE c.challenge_hash = $1
        FOR UPDATE OF c, u;
      `,
        [challengeHash]
      );

      if (queryRes.rows.length === 0) {
        throw new AppError(
          401,
          'INVALID_MFA_CHALLENGE',
          'MFA login challenge is invalid or has expired'
        );
      }

      const row = queryRes.rows[0];

      if (row.attempts >= row.max_attempts) {
        throw new AppError(
          429,
          'MFA_CHALLENGE_EXHAUSTED',
          'MFA challenge attempts exhausted. Please log in again.'
        );
      }

      if (row.is_consumed) {
        throw new AppError(
          401,
          'MFA_CHALLENGE_CONSUMED',
          'MFA login challenge has already been consumed'
        );
      }

      if (new Date(row.expires_at) <= new Date()) {
        throw new AppError(401, 'MFA_CHALLENGE_EXPIRED', 'MFA login challenge has expired');
      }

      if (!row.is_active) {
        throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is inactive');
      }

      if (!row.mfa_enabled || !row.mfa_secret) {
        throw new AppError(
          401,
          'MFA_DISABLED',
          'Multi-factor authentication is not active on this account'
        );
      }

      // Invalidate if token_version changed since challenge issue
      if (row.current_token_version !== row.token_version_at_issue) {
        throw new AppError(
          401,
          'MFA_CHALLENGE_INVALIDATED',
          'MFA challenge invalidated due to credential change'
        );
      }

      // Enforce account-wide verification rate limit across all challenges (10 attempts / 15m)
      await checkMfaVerificationAccountRateLimit(row.user_id);

      // Decrypt active secret
      const plaintextSecret = decryptMfaSecret(row.mfa_secret, row.user_id, 'active');
      const lastStep = row.last_totp_step ? parseInt(row.last_totp_step, 10) : null;
      const verifyResult = verifyTotpWithDrift(plaintextSecret, totpCode, {
        lastAcceptedStep: lastStep,
      });

      if (!verifyResult.valid || verifyResult.matchedStep === undefined) {
        // Failed attempt: increment counter atomically and commit failure state
        const nextAttempts = row.attempts + 1;
        const isNowExhausted = nextAttempts >= row.max_attempts;

        await client.query(
          `
          UPDATE mfa_login_challenges
          SET attempts = $1,
              is_consumed = CASE WHEN $2 = TRUE THEN TRUE ELSE is_consumed END,
              consumed_at = CASE WHEN $2 = TRUE THEN NOW() ELSE consumed_at END
          WHERE id = $3;
        `,
          [nextAttempts, isNowExhausted, row.challenge_id]
        );

        await this.writeAuditLog(
          row.user_id,
          'UPDATE',
          { event: 'MFA_LOGIN_FAILURE', reason: 'INVALID_TOTP', attempts: nextAttempts },
          ip,
          client
        );

        await client.query('COMMIT');

        if (isNowExhausted) {
          throw new AppError(
            429,
            'MFA_CHALLENGE_EXHAUSTED',
            'MFA challenge attempts exhausted. Please log in again.'
          );
        } else {
          throw new AppError(
            401,
            'INVALID_MFA_CODE',
            'Invalid verification code. Please check your authenticator clock.'
          );
        }
      }

      // Successful verification:
      // Consume challenge
      await client.query(
        `
        UPDATE mfa_login_challenges
        SET is_consumed = TRUE,
            consumed_at = NOW()
        WHERE id = $1;
      `,
        [row.challenge_id]
      );

      // Monotonically record accepted TOTP step
      await client.query(
        `
        UPDATE users
        SET last_totp_step = $1,
            updated_at = NOW()
        WHERE id = $2;
      `,
        [verifyResult.matchedStep, row.user_id]
      );

      // Fetch authoritative roles
      const rolesRes = await client.query<{ name: string }>(
        `
        SELECT r.name
        FROM user_roles ur
        JOIN roles r ON ur.role_id = r.id
        WHERE ur.user_id = $1
        ORDER BY r.name;
      `,
        [row.user_id]
      );
      const roles = rolesRes.rows.map(r => r.name as Role);

      // Generate access token and refresh session
      const tokenVersion = parseInt(row.current_token_version, 10);
      const accessToken = jwt.sign(
        {
          sub: row.user_id,
          email: row.email,
          roles,
          token_version: tokenVersion,
        },
        env.JWT_ACCESS_SECRET,
        {
          algorithm: 'HS256',
          expiresIn: env.JWT_ACCESS_EXPIRY as jwt.SignOptions['expiresIn'],
          issuer: env.JWT_ISSUER,
          audience: env.JWT_AUDIENCE,
        }
      );

      const rawRefreshToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
      const familyId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      await client.query(
        `
        INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
        VALUES ($1, $2, $3, $4);
      `,
        [row.user_id, tokenHash, familyId, expiresAt]
      );

      // Audit login success
      await this.writeAuditLog(
        row.user_id,
        'UPDATE',
        { event: 'MFA_LOGIN_SUCCESS', method: 'TOTP', matched_step: verifyResult.matchedStep },
        ip,
        client
      );

      // Reset account verification attempt counter upon successful login
      await resetAccountVerificationRateLimit(row.user_id);

      await client.query('COMMIT');

      const userProfile: AuthUser = {
        id: row.user_id,
        email: row.email,
        first_name: row.first_name,
        last_name: row.last_name,
        roles,
        recording_exempt: row.recording_exempt,
        is_active: row.is_active,
        created_at: row.user_created_at.toISOString(),
      };

      return {
        access_token: accessToken,
        refresh_token: rawRefreshToken,
        expires_in: 900,
        user: userProfile,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Completes login challenge verification using a single-use Crockford Base32 recovery code.
   */
  async recoverLoginChallenge(
    challengeToken: string,
    rawRecoveryCode: string,
    ip = '127.0.0.1',
    _userAgent?: string
  ): Promise<MfaLoginSuccessResult> {
    const challengeHash = hashMfaChallengeToken(challengeToken);
    // Rate limit recovery requests by IP (10 / 15m) and Challenge (5 / 15m)
    await checkMfaRecoveryRateLimit(ip, challengeHash);

    const normalized = normalizeRecoveryCode(rawRecoveryCode);
    if (!normalized) {
      throw new AppError(
        400,
        'INVALID_RECOVERY_CODE',
        'Invalid recovery code format. Must be 16 Crockford Base32 characters.'
      );
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      // Fetch challenge and user
      const queryRes = await client.query<{
        challenge_id: string;
        attempts: number;
        max_attempts: number;
        is_consumed: boolean;
        expires_at: Date;
        token_version_at_issue: string;
        user_id: string;
        email: string;
        first_name: string;
        last_name: string;
        is_active: boolean;
        mfa_enabled: boolean;
        current_token_version: string;
        recording_exempt: boolean;
        user_created_at: Date;
      }>(
        `
        SELECT 
            c.id AS challenge_id,
            c.attempts,
            c.max_attempts,
            c.is_consumed,
            c.expires_at,
            c.token_version_at_issue,
            u.id AS user_id,
            u.email,
            u.first_name,
            u.last_name,
            u.is_active,
            u.mfa_enabled,
            u.token_version AS current_token_version,
            u.recording_exempt,
            u.created_at AS user_created_at
        FROM public.mfa_login_challenges c
        JOIN public.users u ON u.id = c.user_id
        WHERE c.challenge_hash = $1
        FOR UPDATE OF c, u;
      `,
        [challengeHash]
      );

      if (queryRes.rows.length === 0) {
        throw new AppError(
          401,
          'INVALID_MFA_CHALLENGE',
          'MFA login challenge is invalid or has expired'
        );
      }

      const row = queryRes.rows[0];

      if (row.attempts >= row.max_attempts) {
        throw new AppError(
          429,
          'MFA_CHALLENGE_EXHAUSTED',
          'MFA challenge attempts exhausted. Please log in again.'
        );
      }

      if (row.is_consumed) {
        throw new AppError(
          401,
          'MFA_CHALLENGE_CONSUMED',
          'MFA login challenge has already been consumed'
        );
      }

      if (new Date(row.expires_at) <= new Date()) {
        throw new AppError(401, 'MFA_CHALLENGE_EXPIRED', 'MFA login challenge has expired');
      }

      if (!row.is_active) {
        throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is inactive');
      }

      if (!row.mfa_enabled) {
        throw new AppError(
          401,
          'MFA_DISABLED',
          'Multi-factor authentication is not active on this account'
        );
      }

      if (row.current_token_version !== row.token_version_at_issue) {
        throw new AppError(
          401,
          'MFA_CHALLENGE_INVALIDATED',
          'MFA challenge invalidated due to credential change'
        );
      }

      // Enforce account-wide recovery rate limit across all challenges (10 attempts / 15m)
      await checkMfaRecoveryAccountRateLimit(row.user_id);

      // Fetch candidate recovery code by selector
      const codeRes = await client.query<{
        id: string;
        code_hash: string;
        is_used: boolean;
      }>(
        `
        SELECT id, code_hash, is_used
        FROM mfa_recovery_codes
        WHERE user_id = $1 AND code_selector = $2
        FOR UPDATE;
      `,
        [row.user_id, normalized.selector]
      );

      let codeMatches = false;
      let recoveryRowId: string | null = null;

      if (codeRes.rows.length > 0 && !codeRes.rows[0].is_used) {
        recoveryRowId = codeRes.rows[0].id;
        codeMatches = await verifyRecoveryCodeHash(
          normalized.secretSuffix,
          codeRes.rows[0].code_hash
        );
      }

      if (!codeMatches || !recoveryRowId) {
        // Failed attempt: increment counter atomically
        const nextAttempts = row.attempts + 1;
        const isNowExhausted = nextAttempts >= row.max_attempts;

        await client.query(
          `
          UPDATE mfa_login_challenges
          SET attempts = $1,
              is_consumed = CASE WHEN $2 = TRUE THEN TRUE ELSE is_consumed END,
              consumed_at = CASE WHEN $2 = TRUE THEN NOW() ELSE consumed_at END
          WHERE id = $3;
        `,
          [nextAttempts, isNowExhausted, row.challenge_id]
        );

        await this.writeAuditLog(
          row.user_id,
          'UPDATE',
          { event: 'MFA_LOGIN_FAILURE', reason: 'INVALID_RECOVERY_CODE', attempts: nextAttempts },
          ip,
          client
        );

        await client.query('COMMIT');

        if (isNowExhausted) {
          throw new AppError(
            429,
            'MFA_CHALLENGE_EXHAUSTED',
            'MFA challenge attempts exhausted. Please log in again.'
          );
        } else {
          throw new AppError(
            401,
            'INVALID_RECOVERY_CODE',
            'Invalid or previously consumed recovery code'
          );
        }
      }

      // Success: consume recovery code and challenge
      await client.query(
        `
        UPDATE mfa_recovery_codes
        SET is_used = TRUE,
            used_at = NOW()
        WHERE id = $1;
      `,
        [recoveryRowId]
      );

      await client.query(
        `
        UPDATE mfa_login_challenges
        SET is_consumed = TRUE,
            consumed_at = NOW()
        WHERE id = $1;
      `,
        [row.challenge_id]
      );

      // Fetch roles & issue tokens
      const rolesRes = await client.query<{ name: string }>(
        `
        SELECT r.name
        FROM user_roles ur
        JOIN roles r ON ur.role_id = r.id
        WHERE ur.user_id = $1
        ORDER BY r.name;
      `,
        [row.user_id]
      );
      const roles = rolesRes.rows.map(r => r.name as Role);

      const tokenVersion = parseInt(row.current_token_version, 10);
      const accessToken = jwt.sign(
        {
          sub: row.user_id,
          email: row.email,
          roles,
          token_version: tokenVersion,
        },
        env.JWT_ACCESS_SECRET,
        {
          algorithm: 'HS256',
          expiresIn: env.JWT_ACCESS_EXPIRY as jwt.SignOptions['expiresIn'],
          issuer: env.JWT_ISSUER,
          audience: env.JWT_AUDIENCE,
        }
      );

      const rawRefreshToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
      const familyId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      await client.query(
        `
        INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
        VALUES ($1, $2, $3, $4);
      `,
        [row.user_id, tokenHash, familyId, expiresAt]
      );

      await this.writeAuditLog(
        row.user_id,
        'UPDATE',
        { event: 'MFA_RECOVERY_LOGIN_SUCCESS', selector: normalized.selector },
        ip,
        client
      );

      // Reset account recovery and verification attempt counters upon successful recovery login
      await resetAccountRecoveryRateLimit(row.user_id);
      await resetAccountVerificationRateLimit(row.user_id);

      await client.query('COMMIT');

      const userProfile: AuthUser = {
        id: row.user_id,
        email: row.email,
        first_name: row.first_name,
        last_name: row.last_name,
        roles,
        recording_exempt: row.recording_exempt,
        is_active: row.is_active,
        created_at: row.user_created_at.toISOString(),
      };

      return {
        access_token: accessToken,
        refresh_token: rawRefreshToken,
        expires_in: 900,
        user: userProfile,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Disables MFA on an account:
   * - Requires password and current valid TOTP
   * - Clears mfa_secret, pending state, last_totp_step, and sets mfa_enabled = FALSE
   * - Deletes recovery codes and outstanding challenges
   * - Bumps token_version and invalidates all active refresh tokens
   */
  async disableMfa(
    userId: string,
    password: string,
    totpCode: string,
    ip = '127.0.0.1'
  ): Promise<{ message: string }> {
    await checkMfaDisableRateLimit(ip, userId);

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const userRes = await client.query<{
        id: string;
        is_active: boolean;
        password_hash: string | null;
        mfa_enabled: boolean;
        mfa_secret: string | null;
        last_totp_step: string | null;
      }>(
        `
        SELECT id, is_active, password_hash, mfa_enabled, mfa_secret, last_totp_step
        FROM users
        WHERE id = $1
        FOR UPDATE;
      `,
        [userId]
      );

      if (userRes.rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User record not found');
      }

      const user = userRes.rows[0];

      if (!user.is_active || user.password_hash === null) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Account is inactive');
      }

      const isPasswordValid = await argon2.verify(user.password_hash, password);
      if (!isPasswordValid) {
        throw new AppError(
          401,
          'INVALID_CREDENTIALS',
          'Invalid password. Re-authentication required to disable MFA.'
        );
      }

      if (!user.mfa_enabled || !user.mfa_secret) {
        throw new AppError(
          400,
          'MFA_NOT_ENABLED',
          'Multi-factor authentication is not currently active on this account'
        );
      }

      // Verify current TOTP
      const plaintextSecret = decryptMfaSecret(user.mfa_secret, user.id, 'active');
      const lastStep = user.last_totp_step ? parseInt(user.last_totp_step, 10) : null;
      const verifyResult = verifyTotpWithDrift(plaintextSecret, totpCode, {
        lastAcceptedStep: lastStep,
      });

      if (!verifyResult.valid) {
        throw new AppError(
          400,
          'INVALID_MFA_CODE',
          'Invalid or replayed verification code. Please check your authenticator.'
        );
      }

      // Update user to disable MFA and increment token_version
      await client.query(
        `
        UPDATE users
        SET mfa_enabled = FALSE,
            mfa_secret = NULL,
            mfa_pending_secret = NULL,
            mfa_pending_expires_at = NULL,
            last_totp_step = NULL,
            token_version = token_version + 1,
            updated_at = NOW()
        WHERE id = $1;
      `,
        [user.id]
      );

      // Delete recovery codes
      await client.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1;', [user.id]);

      // Invalidate outstanding MFA challenges
      await client.query(
        `UPDATE mfa_login_challenges
         SET is_consumed = TRUE, consumed_at = NOW()
         WHERE user_id = $1 AND is_consumed = FALSE;`,
        [user.id]
      );

      // Revoke refresh sessions
      await client.query(
        `UPDATE refresh_tokens
         SET is_revoked = TRUE
         WHERE user_id = $1 AND is_revoked = FALSE;`,
        [user.id]
      );

      await this.writeAuditLog(user.id, 'UPDATE', { event: 'MFA_DISABLED' }, ip, client);

      await client.query('COMMIT');

      return { message: 'Multi-factor authentication has been disabled. You must log in again.' };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Initiates authenticator device replacement with step-up verification:
   * Requires password AND (current TOTP OR valid recovery code).
   * Generates new pending secret while keeping old secret active until confirmed.
   */
  async initiateReplacement(
    userId: string,
    password: string,
    options: { currentTotpCode?: string; recoveryCode?: string },
    ip = '127.0.0.1'
  ): Promise<{ provisioning_uri: string; qr_data_url: string; expires_at: string }> {
    await checkMfaReplaceRateLimit(ip, userId);

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const userRes = await client.query<{
        id: string;
        email: string;
        is_active: boolean;
        password_hash: string | null;
        mfa_enabled: boolean;
        mfa_secret: string | null;
        last_totp_step: string | null;
      }>(
        `
        SELECT id, email, is_active, password_hash, mfa_enabled, mfa_secret, last_totp_step
        FROM users
        WHERE id = $1
        FOR UPDATE;
      `,
        [userId]
      );

      if (userRes.rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User record not found');
      }

      const user = userRes.rows[0];

      if (!user.is_active || user.password_hash === null) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Account is inactive');
      }

      const isPasswordValid = await argon2.verify(user.password_hash, password);
      if (!isPasswordValid) {
        throw new AppError(
          401,
          'INVALID_CREDENTIALS',
          'Invalid password. Re-authentication required for device replacement.'
        );
      }

      if (!user.mfa_enabled || !user.mfa_secret) {
        throw new AppError(
          400,
          'MFA_NOT_ENABLED',
          'MFA is not currently active on this account. Use the enrollment endpoint.'
        );
      }

      // Step-up authentication
      let stepUpVerified = false;

      if (options.currentTotpCode) {
        const plaintextSecret = decryptMfaSecret(user.mfa_secret, user.id, 'active');
        const lastStep = user.last_totp_step ? parseInt(user.last_totp_step, 10) : null;
        const totpRes = verifyTotpWithDrift(plaintextSecret, options.currentTotpCode, {
          lastAcceptedStep: lastStep,
        });
        if (totpRes.valid && totpRes.matchedStep !== undefined) {
          stepUpVerified = true;
          await client.query(
            'UPDATE users SET last_totp_step = $1, updated_at = NOW() WHERE id = $2;',
            [totpRes.matchedStep, user.id]
          );
        }
      } else if (options.recoveryCode) {
        const normalized = normalizeRecoveryCode(options.recoveryCode);
        if (normalized) {
          const codeRes = await client.query<{ id: string; code_hash: string; is_used: boolean }>(
            `
            SELECT id, code_hash, is_used
            FROM mfa_recovery_codes
            WHERE user_id = $1 AND code_selector = $2
            FOR UPDATE;
          `,
            [user.id, normalized.selector]
          );

          if (codeRes.rows.length > 0 && !codeRes.rows[0].is_used) {
            const matches = await verifyRecoveryCodeHash(
              normalized.secretSuffix,
              codeRes.rows[0].code_hash
            );
            if (matches) {
              await client.query(
                'UPDATE mfa_recovery_codes SET is_used = TRUE, used_at = NOW() WHERE id = $1;',
                [codeRes.rows[0].id]
              );
              stepUpVerified = true;
            }
          }
        }
      }

      if (!stepUpVerified) {
        throw new AppError(
          401,
          'INVALID_MFA_STEP_UP',
          'Invalid step-up verification code or recovery code'
        );
      }

      // Generate new pending secret
      const enrollment = await generateTotpEnrollment(user.email);
      const encryptedPendingSecret = encryptMfaSecret(enrollment.secret, user.id, 'pending');

      const updateRes = await client.query<{ mfa_pending_expires_at: Date }>(
        `
        UPDATE users
        SET mfa_pending_secret = $1,
            mfa_pending_expires_at = NOW() + INTERVAL '15 minutes'
        WHERE id = $2
        RETURNING mfa_pending_expires_at;
      `,
        [encryptedPendingSecret, user.id]
      );

      await this.writeAuditLog(
        user.id,
        'UPDATE',
        { event: 'MFA_AUTHENTICATOR_REPLACEMENT_INITIATED' },
        ip,
        client
      );

      await client.query('COMMIT');

      return {
        provisioning_uri: enrollment.uri,
        qr_data_url: enrollment.qrDataUrl,
        expires_at: updateRes.rows[0].mfa_pending_expires_at.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Regenerates recovery codes with step-up verification (password + TOTP).
   * Revokes all previous recovery codes for the user and generates 8 new codes.
   */
  async regenerateRecoveryCodes(
    userId: string,
    password: string,
    totpCode: string,
    ip = '127.0.0.1'
  ): Promise<{ recovery_codes: string[]; message: string }> {
    await checkMfaRegenerateRecoveryRateLimit(ip, userId);

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const userRes = await client.query<{
        id: string;
        is_active: boolean;
        password_hash: string | null;
        mfa_enabled: boolean;
        mfa_secret: string | null;
        last_totp_step: string | null;
      }>(
        `
        SELECT id, is_active, password_hash, mfa_enabled, mfa_secret, last_totp_step
        FROM users
        WHERE id = $1
        FOR UPDATE;
      `,
        [userId]
      );

      if (userRes.rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User record not found');
      }

      const user = userRes.rows[0];

      if (!user.is_active || user.password_hash === null) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Account is inactive');
      }

      const isPasswordValid = await argon2.verify(user.password_hash, password);
      if (!isPasswordValid) {
        throw new AppError(
          401,
          'INVALID_CREDENTIALS',
          'Invalid password. Re-authentication required.'
        );
      }

      if (!user.mfa_enabled || !user.mfa_secret) {
        throw new AppError(
          400,
          'MFA_NOT_ENABLED',
          'Multi-factor authentication is not active on this account'
        );
      }

      // Verify current TOTP
      const plaintextSecret = decryptMfaSecret(user.mfa_secret, user.id, 'active');
      const lastStep = user.last_totp_step ? parseInt(user.last_totp_step, 10) : null;
      const verifyResult = verifyTotpWithDrift(plaintextSecret, totpCode, {
        lastAcceptedStep: lastStep,
      });

      if (!verifyResult.valid || verifyResult.matchedStep === undefined) {
        throw new AppError(400, 'INVALID_MFA_CODE', 'Invalid or replayed verification code.');
      }

      // Update last_totp_step to prevent immediate replay
      await client.query(
        `
        UPDATE users
        SET last_totp_step = $1,
            updated_at = NOW()
        WHERE id = $2;
      `,
        [verifyResult.matchedStep, user.id]
      );

      // Delete existing recovery codes
      await client.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1;', [user.id]);

      // Generate 8 new recovery codes
      const { plaintextCodes, hashedCodes } = await generateRecoveryCodesBatch();
      const batchId = crypto.randomUUID();

      for (const code of hashedCodes) {
        await client.query(
          `
          INSERT INTO mfa_recovery_codes (user_id, batch_id, code_selector, code_hash, is_used)
          VALUES ($1, $2, $3, $4, FALSE);
        `,
          [user.id, batchId, code.selector, code.hash]
        );
      }

      await this.writeAuditLog(
        user.id,
        'UPDATE',
        { event: 'MFA_RECOVERY_CODES_REGENERATED', count: 8 },
        ip,
        client
      );

      await client.query('COMMIT');

      return {
        recovery_codes: plaintextCodes,
        message: 'New recovery codes generated. All previous recovery codes have been revoked.',
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

export const mfaService = new MfaService();
