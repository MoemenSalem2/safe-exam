import argon2 from 'argon2';
import { Role } from '@safe-exam/shared';
import { migrationPool, closeDatabasePool } from '../config/database.js';

/**
 * CLI script to provision an initial Administrator account in a fresh database.
 * Uses migrationPool (safe_exam_dev) to invoke the security-definer assign_privileged_role
 * function and records an immutable audit event.
 *
 * Required environment variables:
 *   ADMIN_EMAIL, ADMIN_PASSWORD (>= 12 chars), ADMIN_FIRST_NAME, ADMIN_LAST_NAME
 */
async function provisionAdmin(): Promise<void> {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  const firstName = (process.env.ADMIN_FIRST_NAME || 'System').trim();
  const lastName = (process.env.ADMIN_LAST_NAME || 'Administrator').trim();

  if (!email || !email.includes('@')) {
    throw new Error('ADMIN_EMAIL must be set to a valid email address.');
  }
  if (password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters long.');
  }

  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });

  const client = await migrationPool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query<{ id: string }>(`SELECT id FROM users WHERE email = $1;`, [
      email,
    ]);

    let userId: string;
    if (existing.rows.length > 0) {
      userId = existing.rows[0].id;
      await client.query(
        `UPDATE users SET password_hash = $2, is_active = TRUE, token_version = token_version + 1, updated_at = NOW() WHERE id = $1;`,
        [userId, passwordHash]
      );
    } else {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, first_name, last_name, is_active, mfa_enabled)
         VALUES ($1, $2, $3, $4, TRUE, FALSE)
         RETURNING id;`,
        [email, passwordHash, firstName, lastName]
      );
      userId = inserted.rows[0].id;
    }

    await client.query('SELECT assign_privileged_role($1, $2);', [userId, Role.ADMINISTRATOR]);

    await client.query(
      `INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
       VALUES ($1::uuid, 'USER', $1::text, 'CREATE', $2::jsonb, '127.0.0.1');`,
      [
        userId,
        JSON.stringify({
          event: 'INITIAL_ADMIN_PROVISIONED',
          assigned_role: Role.ADMINISTRATOR,
          provisioned_via: 'cli_provision_admin',
        }),
      ]
    );

    await client.query('COMMIT');
    // eslint-disable-next-line no-console
    console.log(`Administrator account provisioned successfully for ${email} (id: ${userId}).`);
    // eslint-disable-next-line no-console
    console.log('ACTION REQUIRED: Sign in immediately and enroll TOTP MFA at /mfa/enroll.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

provisionAdmin()
  .then(async () => {
    await closeDatabasePool();
    process.exit(0);
  })
  .catch(async err => {
    // eslint-disable-next-line no-console
    console.error('Administrator provisioning failed:', err instanceof Error ? err.message : err);
    await closeDatabasePool();
    process.exit(1);
  });
