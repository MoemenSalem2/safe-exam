import crypto from 'crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { pool } from '../../config/database.js';
import { env } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import { Role, RegisterStudentInput, LoginInput, AuthUser } from '@safe-exam/shared';
import { generateMfaChallengeToken, hashMfaChallengeToken } from '../../config/mfaCrypto.js';
import { checkMfaChallengeCreationRateLimit } from '../../config/redis.js';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  roles: Role[];
  token_version: number;
  iat?: number;
  exp?: number;
}

// Pre-computed static Argon2id hash for constant-time dummy verification on unknown user
const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHR2YWx1ZXNhbHQ$5VwJ00vE1WpYpW9vW45B0PZ1fD9m5J3A9w7Q1Z5e9Xw';

export type LoginResult =
  | {
      mfa_required: false;
      access_token: string;
      refresh_token: string;
      expires_in: number;
      user: AuthUser;
    }
  | {
      mfa_required: true;
      challenge_token: string;
      expires_at: string;
    };

export class AuthService {
  /**
   * Hashes a plaintext password using Argon2id with OWASP-recommended parameters
   * Memory: 64MB (65536 KB), Iterations: 3, Parallelism: 4
   */
  async hashPassword(password: string): Promise<string> {
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });
  }

  /**
   * Verifies a plaintext password against an Argon2id hash
   */
  async verifyPassword(hash: string, plaintext: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, plaintext);
    } catch {
      return false;
    }
  }

  /**
   * Performs a dummy hash verification to mitigate timing-based account enumeration
   */
  private async dummyVerify(password: string): Promise<void> {
    try {
      await argon2.verify(DUMMY_ARGON2_HASH, password);
    } catch {
      // ignore
    }
  }

  /**
   * Signs a short-lived (15-minute) stateless JWT access token
   */
  generateAccessToken(user: {
    id: string;
    email: string;
    roles: Role[];
    token_version: number;
  }): string {
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
      token_version: user.token_version,
    };

    return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn: env.JWT_ACCESS_EXPIRY as jwt.SignOptions['expiresIn'],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
  }

  /**
   * Verifies and decodes a JWT access token
   */
  verifyAccessToken(token: string): AccessTokenPayload {
    try {
      return jwt.verify(token, env.JWT_ACCESS_SECRET, {
        algorithms: ['HS256'],
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
      }) as AccessTokenPayload;
    } catch (err: unknown) {
      const jwtErr = err as { name?: string; message?: string };
      if (jwtErr.name === 'TokenExpiredError') {
        throw new AppError(401, 'TOKEN_EXPIRED', 'Access token has expired');
      }
      throw new AppError(401, 'INVALID_TOKEN', 'Access token signature or format is invalid');
    }
  }

  /**
   * Public Student Self-Registration
   * Transactionally persists user and assigns STUDENT role via approved procedure assign_student_role
   */
  async registerStudent(input: RegisterStudentInput): Promise<{
    user_id: string;
    email: string;
    role: Role;
    created_at: string;
  }> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const hashedPassword = await this.hashPassword(input.password);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Check for existing account
      const existingRes = await client.query('SELECT id FROM users WHERE email = $1;', [
        normalizedEmail,
      ]);
      if (existingRes.rows.length > 0) {
        throw new AppError(409, 'RESOURCE_CONFLICT', 'Email address is already registered');
      }

      // Insert user record with active status and password hash
      const userRes = await client.query<{ id: string; email: string; created_at: Date }>(
        `
        INSERT INTO users (email, password_hash, first_name, last_name, is_active)
        VALUES ($1, $2, $3, $4, TRUE)
        RETURNING id, email, created_at;
      `,
        [normalizedEmail, hashedPassword, input.first_name.trim(), input.last_name.trim()]
      );

      const newUser = userRes.rows[0];

      // Assign STUDENT role via approved database procedure
      await client.query('SELECT assign_student_role($1);', [newUser.id]);

      await client.query('COMMIT');

      return {
        user_id: newUser.id,
        email: newUser.email,
        role: Role.STUDENT,
        created_at: newUser.created_at.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Authenticates user credentials, enforces account invariants, and issues tokens or MFA challenge
   */
  async login(input: LoginInput, ip = '127.0.0.1', userAgent?: string): Promise<LoginResult> {
    const normalizedEmail = input.email.trim().toLowerCase();

    // Fetch user by email
    const userRes = await pool.query<{
      id: string;
      email: string;
      password_hash: string | null;
      first_name: string;
      last_name: string;
      token_version: string;
      is_active: boolean;
      mfa_enabled: boolean;
      recording_exempt: boolean;
      created_at: Date;
    }>(
      `
      SELECT id, email, password_hash, first_name, last_name, token_version,
             is_active, mfa_enabled, recording_exempt, created_at
      FROM users
      WHERE email = $1;
    `,
      [normalizedEmail]
    );

    const user = userRes.rows[0];

    // If user does not exist, run dummy verify to prevent timing attack enumeration
    if (!user) {
      await this.dummyVerify(input.password);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    // Reject inactive or erased accounts (password_hash is null or is_active is false)
    if (!user.is_active || user.password_hash === null) {
      await this.dummyVerify(input.password);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    // Verify password hash
    const isValidPassword = await this.verifyPassword(user.password_hash, input.password);
    if (!isValidPassword) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    // MFA enforcement boundary
    if (user.mfa_enabled) {
      await checkMfaChallengeCreationRateLimit(ip, user.id);

      const challengeToken = generateMfaChallengeToken();
      const challengeHash = hashMfaChallengeToken(challengeToken);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
      const tokenVersion = parseInt(user.token_version, 10);

      await pool.query(
        `
        INSERT INTO mfa_login_challenges (
          user_id, token_version_at_issue, challenge_hash, ip_address, user_agent,
          attempts, max_attempts, is_consumed, expires_at
        )
        VALUES ($1, $2, $3, $4::inet, $5, 0, 5, FALSE, $6);
      `,
        [user.id, tokenVersion, challengeHash, ip, userAgent || null, expiresAt]
      );

      try {
        await pool.query(
          `
          INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
          VALUES ($1, 'USER', $2, 'CREATE', $3, $4::inet);
        `,
          [
            user.id,
            user.id,
            JSON.stringify({
              event: 'MFA_LOGIN_CHALLENGE_CREATED',
              expires_at: expiresAt.toISOString(),
            }),
            ip,
          ]
        );
      } catch (err: unknown) {
        // eslint-disable-next-line no-console
        console.warn(
          'Failed to persist audit log entry for MFA challenge:',
          err instanceof Error ? err.message : String(err)
        );
      }

      return {
        mfa_required: true,
        challenge_token: challengeToken,
        expires_at: expiresAt.toISOString(),
      };
    }

    // Fetch authoritative roles
    const rolesRes = await pool.query<{ name: string }>(
      `
      SELECT r.name
      FROM user_roles ur
      JOIN roles r ON ur.role_id = r.id
      WHERE ur.user_id = $1
      ORDER BY r.name;
    `,
      [user.id]
    );

    const roles = rolesRes.rows.map(r => r.name as Role);

    // Generate access token (15m)
    const tokenVersion = parseInt(user.token_version, 10);
    const accessToken = this.generateAccessToken({
      id: user.id,
      email: user.email,
      roles,
      token_version: tokenVersion,
    });

    // Generate rotated refresh token family (7 days)
    const rawRefreshToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
    const familyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await pool.query(
      `
      INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
      VALUES ($1, $2, $3, $4);
    `,
      [user.id, tokenHash, familyId, expiresAt]
    );

    return {
      mfa_required: false,
      access_token: accessToken,
      refresh_token: rawRefreshToken,
      expires_in: 900,
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        roles,
        recording_exempt: user.recording_exempt,
        is_active: user.is_active,
        created_at: user.created_at.toISOString(),
      },
    };
  }

  /**
   * Rotates an active refresh token, detecting and preventing replay attacks
   */
  async rotateRefreshToken(
    rawRefreshToken: string
  ): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
    if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is missing or malformed');
    }

    const tokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Locate token row with row lock
      const tokenRes = await client.query<{
        id: string;
        user_id: string;
        family_id: string;
        is_revoked: boolean;
        expires_at: Date;
      }>(
        `
        SELECT id, user_id, family_id, is_revoked, expires_at
        FROM refresh_tokens
        WHERE token_hash = $1
        FOR UPDATE;
      `,
        [tokenHash]
      );

      const existingToken = tokenRes.rows[0];

      if (!existingToken) {
        throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token');
      }

      // Reuse detection: if already revoked, an adversary is replaying a spent token
      if (existingToken.is_revoked) {
        // Immediate breach protocol: Revoke entire token family
        await client.query(
          `
          UPDATE refresh_tokens
          SET is_revoked = TRUE
          WHERE family_id = $1;
        `,
          [existingToken.family_id]
        );

        await client.query('COMMIT');

        throw new AppError(
          403,
          'TOKEN_REUSE_DETECTED',
          'Refresh token reuse detected. All sessions in family terminated for security.'
        );
      }

      // Expiration check
      if (new Date(existingToken.expires_at) <= new Date()) {
        throw new AppError(401, 'EXPIRED_REFRESH_TOKEN', 'Refresh token has expired');
      }

      // Verify account status
      const userRes = await client.query<{
        id: string;
        email: string;
        token_version: string;
        is_active: boolean;
      }>(
        `
        SELECT id, email, token_version, is_active
        FROM users
        WHERE id = $1;
      `,
        [existingToken.user_id]
      );

      const user = userRes.rows[0];
      if (!user || !user.is_active) {
        // Revoke family if account is deactivated
        await client.query(
          `
          UPDATE refresh_tokens
          SET is_revoked = TRUE
          WHERE family_id = $1;
        `,
          [existingToken.family_id]
        );
        throw new AppError(401, 'ACCOUNT_DEACTIVATED', 'Account is inactive or disabled');
      }

      // Fetch authoritative roles
      const rolesRes = await client.query<{ name: string }>(
        `
        SELECT r.name
        FROM user_roles ur
        JOIN roles r ON ur.role_id = r.id
        WHERE ur.user_id = $1
        ORDER BY r.name;
      `,
        [user.id]
      );
      const roles = rolesRes.rows.map(r => r.name as Role);

      // Generate replacement refresh token in the same family
      const newRawRefreshToken = crypto.randomBytes(32).toString('hex');
      const newTokenHash = crypto.createHash('sha256').update(newRawRefreshToken).digest('hex');
      const newExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      const newInsertRes = await client.query<{ id: string }>(
        `
        INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
        VALUES ($1, $2, $3, $4)
        RETURNING id;
      `,
        [user.id, newTokenHash, existingToken.family_id, newExpiresAt]
      );

      const newChildId = newInsertRes.rows[0].id;

      // Invalidate old token and record lineage pointer
      await client.query(
        `
        UPDATE refresh_tokens
        SET is_revoked = TRUE, replaced_by = $1
        WHERE id = $2;
      `,
        [newChildId, existingToken.id]
      );

      await client.query('COMMIT');

      // Generate new access token
      const tokenVersion = parseInt(user.token_version, 10);
      const newAccessToken = this.generateAccessToken({
        id: user.id,
        email: user.email,
        roles,
        token_version: tokenVersion,
      });

      return {
        access_token: newAccessToken,
        refresh_token: newRawRefreshToken,
        expires_in: 900,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Revokes the active refresh token session
   */
  async logout(rawRefreshToken?: string): Promise<void> {
    if (!rawRefreshToken) return;

    try {
      const tokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
      await pool.query(
        `
        UPDATE refresh_tokens
        SET is_revoked = TRUE
        WHERE token_hash = $1;
      `,
        [tokenHash]
      );
    } catch {
      // Safe no-op on database failure during logout
    }
  }

  /**
   * Retrieves minimal authenticated user profile
   */
  async getCurrentUser(userId: string): Promise<AuthUser> {
    const userRes = await pool.query<{
      id: string;
      email: string;
      first_name: string;
      last_name: string;
      is_active: boolean;
      recording_exempt: boolean;
      created_at: Date;
    }>(
      `
      SELECT id, email, first_name, last_name, is_active, recording_exempt, created_at
      FROM users
      WHERE id = $1 AND is_active = TRUE;
    `,
      [userId]
    );

    const user = userRes.rows[0];
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User profile not found or inactive');
    }

    const rolesRes = await pool.query<{ name: string }>(
      `
      SELECT r.name
      FROM user_roles ur
      JOIN roles r ON ur.role_id = r.id
      WHERE ur.user_id = $1
      ORDER BY r.name;
    `,
      [userId]
    );

    return {
      id: user.id,
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name,
      roles: rolesRes.rows.map(r => r.name as Role),
      recording_exempt: user.recording_exempt,
      is_active: user.is_active,
      created_at: user.created_at.toISOString(),
    };
  }
}

export const authService = new AuthService();
