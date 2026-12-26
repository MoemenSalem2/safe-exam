import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { pool } from '../../config/database.js';
import { env } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import { emailService } from '../../services/email.service.js';
import { authService } from './auth.service.js';

const RESET_TOKEN_TTL_MINUTES = 30;
const GENERIC_FORGOT_MESSAGE =
  'If an active account matches that email address, a password reset link has been sent.';

function sanitizeIp(ip?: string): string {
  if (!ip) return '127.0.0.1';
  const trimmed = ip.trim();
  if (trimmed === '::1' || trimmed === '::ffff:127.0.0.1') return '127.0.0.1';
  const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return isIP(normalized) !== 0 ? normalized : '127.0.0.1';
}

function hashResetToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export class PasswordResetService {
  public async requestPasswordReset(
    email: string,
    ipAddress?: string
  ): Promise<{ message: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const safeIp = sanitizeIp(ipAddress);

    const userRes = await pool.query<{
      id: string;
      email: string;
      first_name: string;
      is_active: boolean;
      password_hash: string | null;
    }>(
      `
      SELECT id, email, first_name, is_active, password_hash
      FROM users
      WHERE LOWER(email) = LOWER($1);
    `,
      [normalizedEmail]
    );

    const user = userRes.rows[0];
    if (!user || !user.is_active || !user.password_hash) {
      return { message: GENERIC_FORGOT_MESSAGE };
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashResetToken(rawToken);
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MINUTES * 60 * 1000);

    await pool.query(
      `
      INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, requested_ip)
      VALUES ($1, $2, $3, $4::inet);
    `,
      [user.id, tokenHash, expiresAt, safeIp]
    );

    const baseUrl = env.APP_PUBLIC_URL.replace(/\/+$/, '');
    const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

    await emailService.sendMail({
      to: user.email,
      subject: 'SafeExam Password Reset Request',
      text: [
        `Hello ${user.first_name},`,
        '',
        `A password reset was requested for your SafeExam account.`,
        `Use the link below within ${RESET_TOKEN_TTL_MINUTES} minutes to set a new password:`,
        resetUrl,
        '',
        'If you did not request this reset, you can safely ignore this email.',
      ].join('\n'),
    });

    await pool
      .query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'USER', $2, 'CREATE', $3::jsonb, $4::inet);
      `,
        [
          user.id,
          user.id,
          JSON.stringify({
            event: 'PASSWORD_RESET_REQUESTED',
            expires_at: expiresAt.toISOString(),
          }),
          safeIp,
        ]
      )
      .catch(err => {
        // eslint-disable-next-line no-console
        console.error('Failed to persist password reset request audit:', err);
      });

    return { message: GENERIC_FORGOT_MESSAGE };
  }

  public async resetPassword(
    rawToken: string,
    newPassword: string,
    ipAddress?: string
  ): Promise<{ message: string }> {
    const tokenHash = hashResetToken(rawToken.trim());
    const safeIp = sanitizeIp(ipAddress);
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const consumeRes = await client.query<{ id: string; user_id: string }>(
        `
        UPDATE password_reset_tokens
        SET used_at = NOW()
        WHERE token_hash = $1
          AND used_at IS NULL
          AND expires_at > NOW()
        RETURNING id, user_id;
      `,
        [tokenHash]
      );

      if (consumeRes.rows.length === 0) {
        throw new AppError(
          400,
          'INVALID_RESET_TOKEN',
          'Password reset token is invalid, expired, or has already been used.'
        );
      }

      const { user_id: userId, id: resetTokenId } = consumeRes.rows[0];
      const userRes = await client.query<{ is_active: boolean }>(
        `SELECT is_active FROM users WHERE id = $1 FOR UPDATE;`,
        [userId]
      );

      if (!userRes.rows[0]?.is_active) {
        throw new AppError(
          400,
          'INVALID_RESET_TOKEN',
          'Password reset token is invalid, expired, or has already been used.'
        );
      }

      const passwordHash = await authService.hashPassword(newPassword);

      await client.query(
        `
        UPDATE users
        SET password_hash = $1,
            token_version = token_version + 1,
            updated_at = NOW()
        WHERE id = $2;
      `,
        [passwordHash, userId]
      );

      await client.query(
        `UPDATE refresh_tokens SET is_revoked = TRUE WHERE user_id = $1 AND is_revoked = FALSE;`,
        [userId]
      );

      await client.query(
        `
        UPDATE password_reset_tokens
        SET used_at = NOW()
        WHERE user_id = $1 AND used_at IS NULL AND id <> $2;
      `,
        [userId, resetTokenId]
      );

      await client.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'USER', $2, 'UPDATE', $3::jsonb, $4::inet);
      `,
        [
          userId,
          userId,
          JSON.stringify({
            event: 'PASSWORD_RESET_COMPLETED',
            reset_token_id: resetTokenId,
            sessions_revoked: true,
          }),
          safeIp,
        ]
      );

      await client.query('COMMIT');
      return { message: 'Password updated successfully. Please sign in with your new password.' };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

export const passwordResetService = new PasswordResetService();
