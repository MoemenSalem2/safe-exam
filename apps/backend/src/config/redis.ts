import { Redis } from 'ioredis';
import crypto from 'crypto';
import { env } from './env.js';
import { AppError } from '../middleware/errorHandler.js';

let redisInstance: Redis | null = null;
let isSimulatedOutage = false;

// Lua script for atomic fixed-window rate limiting
// KEYS[1] = rate limit key
// ARGV[1] = limit (number)
// ARGV[2] = window in seconds (number)
// Returns: [allowed (1 or 0), current count, TTL in seconds]
const RATE_LIMIT_LUA_SCRIPT = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])

local current = redis.call('INCR', key)
if current == 1 then
    redis.call('EXPIRE', key, window)
end

local ttl = redis.call('TTL', key)
if ttl == -1 then
    redis.call('EXPIRE', key, window)
    ttl = window
end

if current > limit then
    return { 0, current, ttl }
else
    return { 1, current, ttl }
end
`;

export async function getRedisClient(): Promise<Redis> {
  if (!redisInstance) {
    const connectionUrl = env.REDIS_URL || `redis://${env.REDIS_HOST}:${env.REDIS_PORT}`;
    redisInstance = new Redis(connectionUrl, {
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      enableOfflineQueue: false, // Fail fast when disconnected
      lazyConnect: true,
    });

    redisInstance.on('error', (err: Error) => {
      if (env.NODE_ENV !== 'test') {
        // eslint-disable-next-line no-console
        console.warn('Redis client error:', err.message);
      }
    });
  }

  if (redisInstance.status === 'wait') {
    await redisInstance.connect();
  } else if (redisInstance.status === 'connecting' || redisInstance.status === 'reconnecting') {
    await new Promise<void>((resolve, reject) => {
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        redisInstance?.removeListener('ready', onReady);
        redisInstance?.removeListener('error', onError);
      };
      redisInstance?.once('ready', onReady);
      redisInstance?.once('error', onError);
    });
  }

  return redisInstance;
}

export async function closeRedis(): Promise<void> {
  if (redisInstance) {
    try {
      await redisInstance.quit();
    } catch {
      redisInstance.disconnect();
    } finally {
      redisInstance = null;
    }
  }
}

/**
 * Utility for integration testing to simulate Redis outage without killing container
 */
export function setSimulatedRedisOutage(outage: boolean): void {
  isSimulatedOutage = outage;
}

/**
 * Utility for test suites to clear MFA rate limit keys
 */
export async function resetMfaRateLimits(): Promise<void> {
  if (isSimulatedOutage) {
    return;
  }
  try {
    const client = await getRedisClient();
    const keys = await client.keys('mfa:rate:*');
    if (keys.length > 0) {
      await client.del(...keys);
    }
  } catch {
    // Suppress in testing
  }
}

/**
 * Hashes an IP address with SHA-256 to avoid storing raw IP identifiers in Redis keys
 */
export function hashIpForRedis(ip: string): string {
  return crypto.createHash('sha256').update(ip.trim()).digest('hex').substring(0, 16);
}

/**
 * Executes the atomic Lua rate limiter script against Redis.
 * Strictly fails closed (HTTP 503) if Redis is unavailable or in error.
 */
export async function executeMfaRateLimit(
  key: string,
  limit: number,
  windowSeconds: number
): Promise<{ allowed: boolean; current: number; ttl: number }> {
  if (isSimulatedOutage) {
    throw new AppError(
      503,
      'RATE_LIMITER_UNAVAILABLE',
      'Multi-factor authentication rate limiting service is unavailable. Please try again later.'
    );
  }

  try {
    const client = await getRedisClient();
    const result = (await client.eval(
      RATE_LIMIT_LUA_SCRIPT,
      1,
      key,
      limit.toString(),
      windowSeconds.toString()
    )) as [number, number, number];

    const allowed = result[0] === 1;
    const current = result[1];
    const ttl = result[2];

    return { allowed, current, ttl };
  } catch (err: unknown) {
    if (err instanceof AppError) {
      throw err;
    }
    // Fail closed per Phase 3.2.2 specification
    throw new AppError(
      503,
      'RATE_LIMITER_UNAVAILABLE',
      'Multi-factor authentication rate limiting service is unavailable. Please try again later.'
    );
  }
}

/**
 * Utility for inspection in tests: retrieves the current integer counter value of a rate limit key
 */
export async function getMfaRateLimitCounter(key: string): Promise<number> {
  if (isSimulatedOutage) return 0;
  try {
    const client = await getRedisClient();
    const val = await client.get(key);
    return val ? parseInt(val, 10) : 0;
  } catch {
    return 0;
  }
}

/**
 * Enforces rate limits for MFA challenge creation:
 * - Per IP: 15 challenges / 15 minutes (900s)
 * - Per Account (User ID): 5 challenges / 15 minutes (900s)
 */
export async function checkMfaChallengeCreationRateLimit(
  ip: string,
  userId: string
): Promise<void> {
  const ipHash = hashIpForRedis(ip);
  const ipKey = `mfa:rate:ip:challenge:${ipHash}`;
  const accountKey = `mfa:rate:account:challenge:${userId}`;

  const ipRes = await executeMfaRateLimit(ipKey, 15, 900);
  if (!ipRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA login challenge attempts from this network. Please try again later.',
      { retry_after_seconds: ipRes.ttl }
    );
  }

  const accountRes = await executeMfaRateLimit(accountKey, 5, 900);
  if (!accountRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA login challenges requested for this account. Please try again later.',
      { retry_after_seconds: accountRes.ttl }
    );
  }
}

/**
 * Enforces rate limits for MFA verification (TOTP):
 * - Per IP: 20 verifications / 15 minutes (900s)
 * - Per Challenge: 10 verifications / 15 minutes (900s)
 * - Per Account (User ID): 10 verifications / 15 minutes (900s) across all challenges
 */
export async function checkMfaVerificationRateLimit(
  ip: string,
  challengeHash?: string,
  userId?: string
): Promise<void> {
  const ipHash = hashIpForRedis(ip);
  const ipKey = `mfa:rate:ip:verify:${ipHash}`;

  const ipRes = await executeMfaRateLimit(ipKey, 20, 900);
  if (!ipRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA verification attempts from this network. Please try again later.',
      { retry_after_seconds: ipRes.ttl }
    );
  }

  if (challengeHash) {
    const targetKey = `mfa:rate:target:verify:${challengeHash}`;
    const targetRes = await executeMfaRateLimit(targetKey, 10, 900);
    if (!targetRes.allowed) {
      throw new AppError(
        429,
        'TOO_MANY_REQUESTS',
        'Too many MFA verification attempts for this challenge. Please request a new login challenge.',
        { retry_after_seconds: targetRes.ttl }
      );
    }
  }

  if (userId) {
    await checkMfaVerificationAccountRateLimit(userId);
  }
}

/**
 * Enforces account-wide rate limits for MFA verification (TOTP):
 * - Per Account (User ID): 10 verifications / 15 minutes (900s) across all challenges
 */
export async function checkMfaVerificationAccountRateLimit(userId: string): Promise<void> {
  const acctKey = `mfa:rate:account:verify:${userId}`;
  const acctRes = await executeMfaRateLimit(acctKey, 10, 900);
  if (!acctRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA verification attempts for this account. Please try again later.',
      { retry_after_seconds: acctRes.ttl }
    );
  }
}

/**
 * Enforces rate limits for MFA recovery login:
 * - Per IP: 20 attempts / 15 minutes (900s)
 * - Per Challenge: 10 attempts / 15 minutes (900s)
 * - Per Account (User ID): 10 attempts / 15 minutes (900s) across all challenges
 */
export async function checkMfaRecoveryRateLimit(
  ip: string,
  challengeHash?: string,
  userId?: string
): Promise<void> {
  const ipHash = hashIpForRedis(ip);
  const ipKey = `mfa:rate:ip:recover:${ipHash}`;

  const ipRes = await executeMfaRateLimit(ipKey, 20, 900);
  if (!ipRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA recovery attempts from this network. Please try again later.',
      { retry_after_seconds: ipRes.ttl }
    );
  }

  if (challengeHash) {
    const targetKey = `mfa:rate:target:recover:${challengeHash}`;
    const targetRes = await executeMfaRateLimit(targetKey, 10, 900);
    if (!targetRes.allowed) {
      throw new AppError(
        429,
        'TOO_MANY_REQUESTS',
        'Too many recovery code attempts for this challenge. Please request a new login challenge.',
        { retry_after_seconds: targetRes.ttl }
      );
    }
  }

  if (userId) {
    await checkMfaRecoveryAccountRateLimit(userId);
  }
}

/**
 * Enforces account-wide rate limits for MFA recovery login:
 * - Per Account (User ID): 10 attempts / 15 minutes (900s) across all challenges
 */
export async function checkMfaRecoveryAccountRateLimit(userId: string): Promise<void> {
  const acctKey = `mfa:rate:account:recover:${userId}`;
  const acctRes = await executeMfaRateLimit(acctKey, 10, 900);
  if (!acctRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many recovery code attempts for this account. Please try again later.',
      { retry_after_seconds: acctRes.ttl }
    );
  }
}

/**
 * Resets account-level verification rate limit for a specific user upon successful authentication.
 * Strictly scopes deletion to the specific user's key to prevent affecting unrelated accounts.
 */
export async function resetAccountVerificationRateLimit(userId: string): Promise<void> {
  if (isSimulatedOutage) return;
  try {
    const client = await getRedisClient();
    await client.del(`mfa:rate:account:verify:${userId}`);
  } catch {
    // Suppress in testing
  }
}

/**
 * Resets account-level recovery rate limit for a specific user upon successful authentication.
 * Strictly scopes deletion to the specific user's key to prevent affecting unrelated accounts.
 */
export async function resetAccountRecoveryRateLimit(userId: string): Promise<void> {
  if (isSimulatedOutage) return;
  try {
    const client = await getRedisClient();
    await client.del(`mfa:rate:account:recover:${userId}`);
  } catch {
    // Suppress in testing
  }
}

/**
 * Enforces rate limits for MFA enrollment initiation:
 * - Per IP: 10 attempts / 15 minutes (900s)
 * - Per Account (User ID): 3 attempts / 15 minutes (900s)
 */
export async function checkMfaEnrollmentRateLimit(ip: string, userId: string): Promise<void> {
  const ipHash = hashIpForRedis(ip);
  const ipKey = `mfa:rate:ip:enroll:${ipHash}`;
  const accountKey = `mfa:rate:account:enroll:${userId}`;

  const ipRes = await executeMfaRateLimit(ipKey, 10, 900);
  if (!ipRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA enrollment attempts from this network. Please try again later.',
      { retry_after_seconds: ipRes.ttl }
    );
  }

  const accountRes = await executeMfaRateLimit(accountKey, 3, 900);
  if (!accountRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA enrollment requests for this account. Please try again later.',
      { retry_after_seconds: accountRes.ttl }
    );
  }
}

/**
 * Enforces rate limits for MFA enrollment confirmation (OTP guess prevention):
 * - Per IP: 15 attempts / 15 minutes (900s)
 * - Per Account (User ID): 5 attempts / 15 minutes (900s)
 */
export async function checkMfaConfirmRateLimit(ip: string, userId: string): Promise<void> {
  const ipHash = hashIpForRedis(ip);
  const ipKey = `mfa:rate:ip:confirm:${ipHash}`;
  const accountKey = `mfa:rate:account:confirm:${userId}`;

  const ipRes = await executeMfaRateLimit(ipKey, 15, 900);
  if (!ipRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA confirmation attempts from this network. Please try again later.',
      { retry_after_seconds: ipRes.ttl }
    );
  }

  const accountRes = await executeMfaRateLimit(accountKey, 5, 900);
  if (!accountRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA confirmation attempts for this account. Please try again later.',
      { retry_after_seconds: accountRes.ttl }
    );
  }
}

/**
 * Enforces rate limits for disabling MFA:
 * - Per IP: 10 attempts / 15 minutes (900s)
 * - Per Account (User ID): 3 attempts / 15 minutes (900s)
 */
export async function checkMfaDisableRateLimit(ip: string, userId: string): Promise<void> {
  const ipHash = hashIpForRedis(ip);
  const ipKey = `mfa:rate:ip:disable:${ipHash}`;
  const accountKey = `mfa:rate:account:disable:${userId}`;

  const ipRes = await executeMfaRateLimit(ipKey, 10, 900);
  if (!ipRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA disable requests from this network. Please try again later.',
      { retry_after_seconds: ipRes.ttl }
    );
  }

  const accountRes = await executeMfaRateLimit(accountKey, 3, 900);
  if (!accountRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many MFA disable requests for this account. Please try again later.',
      { retry_after_seconds: accountRes.ttl }
    );
  }
}

/**
 * Enforces rate limits for authenticator replacement:
 * - Per IP: 10 attempts / 15 minutes (900s)
 * - Per Account (User ID): 3 attempts / 15 minutes (900s)
 */
export async function checkMfaReplaceRateLimit(ip: string, userId: string): Promise<void> {
  const ipHash = hashIpForRedis(ip);
  const ipKey = `mfa:rate:ip:replace:${ipHash}`;
  const accountKey = `mfa:rate:account:replace:${userId}`;

  const ipRes = await executeMfaRateLimit(ipKey, 10, 900);
  if (!ipRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many authenticator replacement requests from this network. Please try again later.',
      { retry_after_seconds: ipRes.ttl }
    );
  }

  const accountRes = await executeMfaRateLimit(accountKey, 3, 900);
  if (!accountRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many authenticator replacement requests for this account. Please try again later.',
      { retry_after_seconds: accountRes.ttl }
    );
  }
}

/**
 * Enforces rate limits for recovery-code regeneration:
 * - Per IP: 10 attempts / 15 minutes (900s)
 * - Per Account (User ID): 3 attempts / 15 minutes (900s)
 */
export async function checkMfaRegenerateRecoveryRateLimit(
  ip: string,
  userId: string
): Promise<void> {
  const ipHash = hashIpForRedis(ip);
  const ipKey = `mfa:rate:ip:regen:${ipHash}`;
  const accountKey = `mfa:rate:account:regen:${userId}`;

  const ipRes = await executeMfaRateLimit(ipKey, 10, 900);
  if (!ipRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many recovery code regeneration requests from this network. Please try again later.',
      { retry_after_seconds: ipRes.ttl }
    );
  }

  const accountRes = await executeMfaRateLimit(accountKey, 3, 900);
  if (!accountRes.allowed) {
    throw new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many recovery code regeneration requests for this account. Please try again later.',
      { retry_after_seconds: accountRes.ttl }
    );
  }
}
