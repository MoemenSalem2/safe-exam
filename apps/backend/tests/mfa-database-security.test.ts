import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';

describe('MFA Database Security, Schema Invariants & Role Privileges', () => {
  let testUserId: string;
  let cascadeUserId: string;

  beforeAll(async () => {
    // 1. Create a primary test user for constraint tests
    const userRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, mfa_enabled)
      VALUES (
        'mfa_sec_test_user@example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$u4+iz8f1NptUyAByQ3EYBA$fdpF0rlDxXeJszqqp7PHA38VJtERgyDZuq31QaGVenQ',
        'MfaSec',
        'Tester',
        TRUE,
        FALSE
      ) RETURNING id;
    `);
    testUserId = userRes.rows[0].id;

    // 2. Create a separate user for cascade deletion tests
    const cascadeUserRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, mfa_enabled)
      VALUES (
        'mfa_cascade_test_user@example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$u4+iz8f1NptUyAByQ3EYBA$fdpF0rlDxXeJszqqp7PHA38VJtERgyDZuq31QaGVenQ',
        'Cascade',
        'Tester',
        TRUE,
        FALSE
      ) RETURNING id;
    `);
    cascadeUserId = cascadeUserRes.rows[0].id;
  });

  afterAll(async () => {
    // Cleanup test records using schema owner (migrationPool)
    if (testUserId) {
      await migrationPool.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [testUserId]);
      await migrationPool.query('DELETE FROM mfa_login_challenges WHERE user_id = $1', [
        testUserId,
      ]);
      await migrationPool.query('DELETE FROM users WHERE id = $1', [testUserId]);
    }
    if (cascadeUserId) {
      await migrationPool.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [
        cascadeUserId,
      ]);
      await migrationPool.query('DELETE FROM mfa_login_challenges WHERE user_id = $1', [
        cascadeUserId,
      ]);
      await migrationPool.query('DELETE FROM users WHERE id = $1', [cascadeUserId]);
    }
    await closeDatabasePool();
  });

  // ==========================================================================
  // 1. Users Table MFA Check Constraints
  // ==========================================================================
  describe('Users Table MFA Check Constraints', () => {
    it('should reject mfa_enabled = TRUE when mfa_secret is NULL (chk_users_mfa_consistency)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query('UPDATE users SET mfa_enabled = TRUE, mfa_secret = NULL WHERE id = $1', [
          testUserId,
        ]);
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514'); // check_violation
    });

    it('should reject mfa_enabled = FALSE when mfa_secret is non-null (chk_users_mfa_consistency)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          "UPDATE users SET mfa_enabled = FALSE, mfa_secret = 'enc_secret_val' WHERE id = $1",
          [testUserId]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should allow consistent mfa_enabled = TRUE with non-null mfa_secret', async () => {
      await pool.query(
        "UPDATE users SET mfa_enabled = TRUE, mfa_secret = 'enc_secret_val' WHERE id = $1",
        [testUserId]
      );
      const res = await pool.query<{ mfa_enabled: boolean; mfa_secret: string }>(
        'SELECT mfa_enabled, mfa_secret FROM users WHERE id = $1',
        [testUserId]
      );
      expect(res.rows[0].mfa_enabled).toBe(true);
      expect(res.rows[0].mfa_secret).toBe('enc_secret_val');

      // Reset
      await pool.query('UPDATE users SET mfa_enabled = FALSE, mfa_secret = NULL WHERE id = $1', [
        testUserId,
      ]);
    });

    it('should reject is_active = FALSE when mfa_enabled = TRUE (chk_users_inactive_mfa_prohibited)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          "UPDATE users SET is_active = FALSE, mfa_enabled = TRUE, mfa_secret = 'enc_secret' WHERE id = $1",
          [testUserId]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject is_active = FALSE when mfa_pending_secret is non-null (chk_users_inactive_mfa_prohibited)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `UPDATE users 
           SET is_active = FALSE, 
               mfa_pending_secret = 'enc_pending', 
               mfa_pending_expires_at = NOW() + INTERVAL '10 minutes' 
           WHERE id = $1`,
          [testUserId]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject inconsistent mfa_pending_secret and mfa_pending_expires_at (chk_users_mfa_pending_consistency)', async () => {
      // 1. Pending secret without expires_at
      let err1: { code?: string } | null = null;
      try {
        await pool.query(
          "UPDATE users SET mfa_pending_secret = 'enc_pending', mfa_pending_expires_at = NULL WHERE id = $1",
          [testUserId]
        );
      } catch (e: unknown) {
        err1 = e as { code?: string };
      }
      expect(err1).not.toBeNull();
      expect(err1?.code).toBe('23514');

      // 2. Pending expires_at without secret
      let err2: { code?: string } | null = null;
      try {
        await pool.query(
          "UPDATE users SET mfa_pending_secret = NULL, mfa_pending_expires_at = NOW() + INTERVAL '10 minutes' WHERE id = $1",
          [testUserId]
        );
      } catch (e: unknown) {
        err2 = e as { code?: string };
      }
      expect(err2).not.toBeNull();
      expect(err2?.code).toBe('23514');
    });

    it('should reject negative last_totp_step (chk_users_last_totp_step_non_negative)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query('UPDATE users SET last_totp_step = -1 WHERE id = $1', [testUserId]);
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should allow non-negative or NULL last_totp_step', async () => {
      await pool.query('UPDATE users SET last_totp_step = 0 WHERE id = $1', [testUserId]);
      let res = await pool.query<{ last_totp_step: string }>(
        'SELECT last_totp_step FROM users WHERE id = $1',
        [testUserId]
      );
      expect(res.rows[0].last_totp_step).toBe('0');

      await pool.query('UPDATE users SET last_totp_step = 58291048 WHERE id = $1', [testUserId]);
      res = await pool.query<{ last_totp_step: string }>(
        'SELECT last_totp_step FROM users WHERE id = $1',
        [testUserId]
      );
      expect(res.rows[0].last_totp_step).toBe('58291048');

      await pool.query('UPDATE users SET last_totp_step = NULL WHERE id = $1', [testUserId]);
      res = await pool.query<{ last_totp_step: string | null }>(
        'SELECT last_totp_step FROM users WHERE id = $1',
        [testUserId]
      );
      expect(res.rows[0].last_totp_step).toBeNull();
    });
  });

  // ==========================================================================
  // 2. MFA Login Challenges Constraints
  // ==========================================================================
  describe('MFA Login Challenges Table Constraints', () => {
    it('should successfully insert a valid challenge record', async () => {
      const challengeHash = 'a'.repeat(64);
      const res = await pool.query<{ id: string }>(
        `
        INSERT INTO mfa_login_challenges (
          user_id, token_version_at_issue, challenge_hash, ip_address, user_agent,
          attempts, max_attempts, is_consumed, expires_at, created_at
        ) VALUES (
          $1, 1, $2, '192.168.1.100', 'Mozilla/5.0 Test Agent',
          0, 5, FALSE, NOW() + INTERVAL '4 minutes 50 seconds', NOW()
        ) RETURNING id;
      `,
        [testUserId, challengeHash]
      );

      expect(res.rows.length).toBe(1);
      const challengeId = res.rows[0].id;

      // Clean up
      await pool.query('DELETE FROM mfa_login_challenges WHERE id = $1', [challengeId]);
    });

    it('should reject challenge lifetime exceeding 5 minutes (chk_mfa_challenge_lifetime)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            0, 5, FALSE, NOW() + INTERVAL '5 minutes 1 second', NOW()
          );
        `,
          [testUserId, 'b'.repeat(64)]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject challenge expires_at <= created_at (chk_mfa_challenge_lifetime)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            0, 5, FALSE, NOW() - INTERVAL '1 second', NOW()
          );
        `,
          [testUserId, 'c'.repeat(64)]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject attempts > max_attempts (chk_mfa_challenge_attempts)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            6, 5, TRUE, NOW() + INTERVAL '4 minutes', NOW()
          );
        `,
          [testUserId, 'd'.repeat(64)]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject attempts < 0 (chk_mfa_challenge_attempts)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            -1, 5, FALSE, NOW() + INTERVAL '4 minutes', NOW()
          );
        `,
          [testUserId, 'e'.repeat(64)]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject max_attempts outside range 1..10 (chk_mfa_challenge_max_attempts)', async () => {
      let err0: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            0, 0, FALSE, NOW() + INTERVAL '4 minutes', NOW()
          );
        `,
          [testUserId, 'f0'.repeat(32)]
        );
      } catch (e: unknown) {
        err0 = e as { code?: string };
      }
      expect(err0).not.toBeNull();
      expect(err0?.code).toBe('23514');

      let err11: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            0, 11, FALSE, NOW() + INTERVAL '4 minutes', NOW()
          );
        `,
          [testUserId, 'f11'.repeat(21) + 'a']
        );
      } catch (e: unknown) {
        err11 = e as { code?: string };
      }
      expect(err11).not.toBeNull();
      expect(err11?.code).toBe('23514');
    });

    it('should reject exhausted challenge (attempts = max_attempts) when is_consumed = FALSE (chk_mfa_challenge_exhausted)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            5, 5, FALSE, NOW() + INTERVAL '4 minutes', NOW()
          );
        `,
          [testUserId, 'ex'.repeat(32)]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should allow exhausted challenge when is_consumed = TRUE and consumed_at is set', async () => {
      const challengeHash = 'ex_consumed'.padEnd(64, '0');
      const res = await pool.query<{ id: string }>(
        `
        INSERT INTO mfa_login_challenges (
          user_id, token_version_at_issue, challenge_hash, ip_address,
          attempts, max_attempts, is_consumed, consumed_at, expires_at, created_at
        ) VALUES (
          $1, 1, $2, '192.168.1.100',
          5, 5, TRUE, NOW(), NOW() + INTERVAL '4 minutes', NOW()
        ) RETURNING id;
      `,
        [testUserId, challengeHash]
      );

      expect(res.rows.length).toBe(1);
      await pool.query('DELETE FROM mfa_login_challenges WHERE id = $1', [res.rows[0].id]);
    });

    it('should reject is_consumed = TRUE with NULL consumed_at (chk_mfa_challenge_consumed)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, consumed_at, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            0, 5, TRUE, NULL, NOW() + INTERVAL '4 minutes', NOW()
          );
        `,
          [testUserId, 'con1'.repeat(16)]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject is_consumed = FALSE with non-null consumed_at (chk_mfa_challenge_consumed)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, consumed_at, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.100',
            0, 5, FALSE, NOW(), NOW() + INTERVAL '4 minutes', NOW()
          );
        `,
          [testUserId, 'con2'.repeat(16)]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject duplicate challenge_hash (uq_mfa_login_challenges_challenge_hash)', async () => {
      const challengeHash = 'dup_hash'.padEnd(64, 'x');
      await pool.query(
        `
        INSERT INTO mfa_login_challenges (
          user_id, token_version_at_issue, challenge_hash, ip_address,
          attempts, max_attempts, is_consumed, expires_at, created_at
        ) VALUES (
          $1, 1, $2, '192.168.1.100',
          0, 5, FALSE, NOW() + INTERVAL '4 minutes', NOW()
        );
      `,
        [testUserId, challengeHash]
      );

      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_login_challenges (
            user_id, token_version_at_issue, challenge_hash, ip_address,
            attempts, max_attempts, is_consumed, expires_at, created_at
          ) VALUES (
            $1, 1, $2, '192.168.1.101',
            0, 5, FALSE, NOW() + INTERVAL '4 minutes', NOW()
          );
        `,
          [testUserId, challengeHash]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }

      // Cleanup
      await pool.query('DELETE FROM mfa_login_challenges WHERE challenge_hash = $1', [
        challengeHash,
      ]);

      expect(err).not.toBeNull();
      expect(err?.code).toBe('23505'); // unique_violation
    });
  });

  // ==========================================================================
  // 3. MFA Recovery Codes Constraints
  // ==========================================================================
  describe('MFA Recovery Codes Table Constraints', () => {
    it('should accept valid 4-character Crockford Base32 selectors', async () => {
      const validSelectors = ['0123', '4567', '89AB', 'CDEF', 'GHJK', 'MNPQ', 'RSTV', 'WXYZ'];
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;

      for (const selector of validSelectors) {
        const res = await pool.query<{ id: string }>(
          `
          INSERT INTO mfa_recovery_codes (
            user_id, batch_id, code_selector, code_hash, is_used, used_at
          ) VALUES (
            $1, $2, $3, '$argon2id$mock_hash_for_test', FALSE, NULL
          ) RETURNING id;
        `,
          [testUserId, batchId, selector]
        );
        expect(res.rows.length).toBe(1);
      }

      // Cleanup
      await pool.query('DELETE FROM mfa_recovery_codes WHERE batch_id = $1', [batchId]);
    });

    it('should reject selectors with excluded Crockford letters I, L, O, U (chk_mfa_recovery_code_selector)', async () => {
      const invalidSelectors = ['A1I2', 'B3L4', 'C5O6', 'D7U8'];
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;

      for (const selector of invalidSelectors) {
        let err: { code?: string } | null = null;
        try {
          await pool.query(
            `
            INSERT INTO mfa_recovery_codes (
              user_id, batch_id, code_selector, code_hash, is_used, used_at
            ) VALUES (
              $1, $2, $3, '$argon2id$mock_hash_for_test', FALSE, NULL
            );
          `,
            [testUserId, batchId, selector]
          );
        } catch (e: unknown) {
          err = e as { code?: string };
        }
        expect(err).not.toBeNull();
        expect(err?.code).toBe('23514');
      }
    });

    it('should reject selectors with invalid length', async () => {
      const shortLengths = ['A', 'AB', 'ABC', ''];
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;

      // 1. Shorter lengths violate chk_mfa_recovery_code_selector (23514)
      for (const selector of shortLengths) {
        let err: { code?: string } | null = null;
        try {
          await pool.query(
            `
            INSERT INTO mfa_recovery_codes (
              user_id, batch_id, code_selector, code_hash, is_used, used_at
            ) VALUES (
              $1, $2, $3, '$argon2id$mock_hash_for_test', FALSE, NULL
            );
          `,
            [testUserId, batchId, selector]
          );
        } catch (e: unknown) {
          err = e as { code?: string };
        }
        expect(err).not.toBeNull();
        expect(err?.code).toBe('23514');
      }

      // 2. Longer lengths violate VARCHAR(4) size limit (22001)
      let errLong: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_recovery_codes (
            user_id, batch_id, code_selector, code_hash, is_used, used_at
          ) VALUES (
            $1, $2, 'ABCDE', '$argon2id$mock_hash_for_test', FALSE, NULL
          );
        `,
          [testUserId, batchId]
        );
      } catch (e: unknown) {
        errLong = e as { code?: string };
      }
      expect(errLong).not.toBeNull();
      expect(errLong?.code).toBe('22001'); // string_data_right_truncation
    });

    it('should reject selectors with lowercase letters or special characters', async () => {
      const invalidChars = ['abcd', 'AB-C', 'AB 1', 'AB_C', 'AB$C'];
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;

      for (const selector of invalidChars) {
        let err: { code?: string } | null = null;
        try {
          await pool.query(
            `
            INSERT INTO mfa_recovery_codes (
              user_id, batch_id, code_selector, code_hash, is_used, used_at
            ) VALUES (
              $1, $2, $3, '$argon2id$mock_hash_for_test', FALSE, NULL
            );
          `,
            [testUserId, batchId, selector]
          );
        } catch (e: unknown) {
          err = e as { code?: string };
        }
        expect(err).not.toBeNull();
        expect(err?.code).toBe('23514');
      }
    });

    it('should reject duplicate (user_id, code_selector) (uq_mfa_recovery_user_selector)', async () => {
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;

      await pool.query(
        `
        INSERT INTO mfa_recovery_codes (
          user_id, batch_id, code_selector, code_hash, is_used, used_at
        ) VALUES (
          $1, $2, 'DP11', '$argon2id$hash1', FALSE, NULL
        );
      `,
        [testUserId, batchId]
      );

      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_recovery_codes (
            user_id, batch_id, code_selector, code_hash, is_used, used_at
          ) VALUES (
            $1, $2, 'DP11', '$argon2id$hash2', FALSE, NULL
          );
        `,
          [testUserId, batchId]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }

      await pool.query('DELETE FROM mfa_recovery_codes WHERE batch_id = $1', [batchId]);

      expect(err).not.toBeNull();
      expect(err?.code).toBe('23505'); // unique_violation
    });

    it('should reject is_used = TRUE with NULL used_at (chk_mfa_recovery_codes_used)', async () => {
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;

      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_recovery_codes (
            user_id, batch_id, code_selector, code_hash, is_used, used_at
          ) VALUES (
            $1, $2, 'USD1', '$argon2id$hash', TRUE, NULL
          );
        `,
          [testUserId, batchId]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });

    it('should reject is_used = FALSE with non-null used_at (chk_mfa_recovery_codes_used)', async () => {
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;

      let err: { code?: string } | null = null;
      try {
        await pool.query(
          `
          INSERT INTO mfa_recovery_codes (
            user_id, batch_id, code_selector, code_hash, is_used, used_at
          ) VALUES (
            $1, $2, 'USD2', '$argon2id$hash', FALSE, NOW()
          );
        `,
          [testUserId, batchId]
        );
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('23514');
    });
  });

  // ==========================================================================
  // 4. Foreign Key Cascade Deletion
  // ==========================================================================
  describe('Foreign Key Cascade Deletion', () => {
    it('should cascade delete challenges and recovery codes when user is deleted', async () => {
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;
      const challengeHash = 'casc_hash'.padEnd(64, '0');

      // Insert challenge for cascadeUserId
      await pool.query(
        `
        INSERT INTO mfa_login_challenges (
          user_id, token_version_at_issue, challenge_hash, ip_address,
          attempts, max_attempts, is_consumed, expires_at, created_at
        ) VALUES (
          $1, 1, $2, '10.0.0.1',
          0, 5, FALSE, NOW() + INTERVAL '4 minutes', NOW()
        );
      `,
        [cascadeUserId, challengeHash]
      );

      // Insert recovery code for cascadeUserId
      await pool.query(
        `
        INSERT INTO mfa_recovery_codes (
          user_id, batch_id, code_selector, code_hash, is_used, used_at
        ) VALUES (
          $1, $2, 'CASC', '$argon2id$casc_hash', FALSE, NULL
        );
      `,
        [cascadeUserId, batchId]
      );

      // Verify records exist
      const challengesBefore = await pool.query(
        'SELECT id FROM mfa_login_challenges WHERE user_id = $1',
        [cascadeUserId]
      );
      expect(challengesBefore.rows.length).toBe(1);

      const codesBefore = await pool.query('SELECT id FROM mfa_recovery_codes WHERE user_id = $1', [
        cascadeUserId,
      ]);
      expect(codesBefore.rows.length).toBe(1);

      // Delete user via migrationPool (schema owner with DELETE privilege on users)
      await migrationPool.query('DELETE FROM users WHERE id = $1', [cascadeUserId]);

      // Verify cascade deletion of child records
      const challengesAfter = await pool.query(
        'SELECT id FROM mfa_login_challenges WHERE user_id = $1',
        [cascadeUserId]
      );
      expect(challengesAfter.rows.length).toBe(0);

      const codesAfter = await pool.query('SELECT id FROM mfa_recovery_codes WHERE user_id = $1', [
        cascadeUserId,
      ]);
      expect(codesAfter.rows.length).toBe(0);
    });
  });

  // ==========================================================================
  // 5. Runtime Role Privilege Boundaries (safe_exam_app)
  // ==========================================================================
  describe('Runtime Role Privilege Boundaries (safe_exam_app)', () => {
    it('should permit safe_exam_app full DML (SELECT, INSERT, UPDATE, DELETE) on mfa_login_challenges', async () => {
      const challengeHash = 'dml_chal'.padEnd(64, '0');

      // INSERT
      const insRes = await pool.query<{ id: string }>(
        `
        INSERT INTO mfa_login_challenges (
          user_id, token_version_at_issue, challenge_hash, ip_address,
          attempts, max_attempts, is_consumed, expires_at, created_at
        ) VALUES (
          $1, 1, $2, '127.0.0.1',
          0, 5, FALSE, NOW() + INTERVAL '4 minutes', NOW()
        ) RETURNING id;
      `,
        [testUserId, challengeHash]
      );
      const challengeId = insRes.rows[0].id;

      // SELECT
      const selRes = await pool.query<{ challenge_hash: string }>(
        'SELECT challenge_hash FROM mfa_login_challenges WHERE id = $1',
        [challengeId]
      );
      expect(selRes.rows[0].challenge_hash).toBe(challengeHash);

      // UPDATE
      await pool.query('UPDATE mfa_login_challenges SET attempts = 1 WHERE id = $1', [challengeId]);
      const updRes = await pool.query<{ attempts: number }>(
        'SELECT attempts FROM mfa_login_challenges WHERE id = $1',
        [challengeId]
      );
      expect(updRes.rows[0].attempts).toBe(1);

      // DELETE
      const delRes = await pool.query('DELETE FROM mfa_login_challenges WHERE id = $1', [
        challengeId,
      ]);
      expect(delRes.rowCount).toBe(1);
    });

    it('should permit safe_exam_app full DML (SELECT, INSERT, UPDATE, DELETE) on mfa_recovery_codes', async () => {
      const batchIdRes = await pool.query<{ gen_random_uuid: string }>('SELECT gen_random_uuid();');
      const batchId = batchIdRes.rows[0].gen_random_uuid;

      // INSERT
      const insRes = await pool.query<{ id: string }>(
        `
        INSERT INTO mfa_recovery_codes (
          user_id, batch_id, code_selector, code_hash, is_used, used_at
        ) VALUES (
          $1, $2, 'DMK1', '$argon2id$dml_hash', FALSE, NULL
        ) RETURNING id;
      `,
        [testUserId, batchId]
      );
      const codeId = insRes.rows[0].id;

      // SELECT
      const selRes = await pool.query<{ code_selector: string }>(
        'SELECT code_selector FROM mfa_recovery_codes WHERE id = $1',
        [codeId]
      );
      expect(selRes.rows[0].code_selector).toBe('DMK1');

      // UPDATE
      await pool.query(
        'UPDATE mfa_recovery_codes SET is_used = TRUE, used_at = NOW() WHERE id = $1',
        [codeId]
      );
      const updRes = await pool.query<{ is_used: boolean }>(
        'SELECT is_used FROM mfa_recovery_codes WHERE id = $1',
        [codeId]
      );
      expect(updRes.rows[0].is_used).toBe(true);

      // DELETE
      const delRes = await pool.query('DELETE FROM mfa_recovery_codes WHERE id = $1', [codeId]);
      expect(delRes.rowCount).toBe(1);
    });

    it('should explicitly deny TRUNCATE on mfa_login_challenges for safe_exam_app (42501)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query('TRUNCATE TABLE mfa_login_challenges;');
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('42501'); // insufficient_privilege
    });

    it('should explicitly deny TRUNCATE on mfa_recovery_codes for safe_exam_app (42501)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query('TRUNCATE TABLE mfa_recovery_codes;');
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('42501');
    });

    it('should explicitly deny DDL (ALTER TABLE) on MFA tables for safe_exam_app (42501)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query('ALTER TABLE mfa_login_challenges ADD COLUMN test_col VARCHAR(10);');
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('42501');
    });

    it('should explicitly deny access to _migrations for safe_exam_app (42501)', async () => {
      let err: { code?: string } | null = null;
      try {
        await pool.query('SELECT * FROM _migrations;');
      } catch (e: unknown) {
        err = e as { code?: string };
      }
      expect(err).not.toBeNull();
      expect(err?.code).toBe('42501');
    });
  });
});
