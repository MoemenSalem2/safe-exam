import rateLimit, {
  MemoryStore,
  type ClientRateLimitInfo,
  type IncrementResponse,
  type Options,
  type RateLimitRequestHandler,
  type Store,
} from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { env } from '../config/env.js';
import { getRedisClient } from '../config/redis.js';

/**
 * Resilient rate-limit store that delegates to RedisStore when Redis is reachable
 * and degrades cleanly to in-memory counting during outages or unit tests.
 */
class ResilientRedisRateLimitStore implements Store {
  public prefix: string;
  public localKeys = false;
  private memoryStore = new MemoryStore();
  private redisStore: RedisStore;
  private windowMs = 60_000;

  constructor(prefix: string) {
    this.prefix = prefix;
    this.redisStore = new RedisStore({
      prefix,
      sendCommand: async (...args: string[]): Promise<RedisReply> => {
        const client = await getRedisClient();
        return (await client.call(args[0], ...args.slice(1))) as RedisReply;
      },
    });
  }

  public init(options: Options): void {
    this.windowMs = options.windowMs;
    this.memoryStore.init(options);
    // Avoid blocking startup or failing when Redis is offline at boot.
    void Promise.resolve().then(() => {
      try {
        this.redisStore.init(options);
      } catch {
        // Fallback handles calls transparently when Redis is unavailable.
      }
    });
  }

  public async increment(key: string): Promise<IncrementResponse> {
    try {
      return await this.redisStore.increment(key);
    } catch {
      return this.memoryStore.increment(key);
    }
  }

  public async decrement(key: string): Promise<void> {
    try {
      await this.redisStore.decrement(key);
    } catch {
      await this.memoryStore.decrement(key);
    }
  }

  public async resetKey(key: string): Promise<void> {
    try {
      await this.redisStore.resetKey(key);
    } catch {
      await this.memoryStore.resetKey(key);
    }
  }

  public async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    try {
      return await this.redisStore.get(key);
    } catch {
      return this.memoryStore.get(key);
    }
  }

  public shutdown(): void {
    this.memoryStore.shutdown();
  }

  public getWindowMs(): number {
    return this.windowMs;
  }
}

export interface CreateRateLimiterOptions {
  prefix: string;
  windowMs: number;
  max: number;
  message: string;
}

export function createRateLimiter(options: CreateRateLimiterOptions): RateLimitRequestHandler {
  const isTest = process.env.NODE_ENV === 'test' || env.NODE_ENV === 'test';
  const useRedis = !isTest && process.env.RATE_LIMIT_STORE !== 'memory';

  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: true,
    store: useRedis ? new ResilientRedisRateLimitStore(`rl:${options.prefix}:`) : undefined,
    skip: () => isTest && !process.env.ENABLE_TEST_RATE_LIMIT,
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: options.message,
          details: null,
          timestamp: new Date().toISOString(),
        },
      });
    },
  });
}
