import { z } from 'zod';
import dotenv from 'dotenv';
import path from 'path';

// Load .env file from workspace root or current directory
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  // PostgreSQL Application Runtime Connection (Role: safe_exam_app)
  POSTGRES_HOST: z.string().default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().positive().default(5432),
  POSTGRES_USER: z.string().default('safe_exam_app'),
  POSTGRES_PASSWORD: z.string().default('safe_exam_app_runtime_secret'),
  POSTGRES_DB: z.string().default('safe_exam_db'),
  DATABASE_URL: z.string().optional(),
  DATABASE_POOL_MIN: z.coerce.number().nonnegative().default(2),
  DATABASE_POOL_MAX: z.coerce.number().positive().default(10),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().positive().default(10000),

  // PostgreSQL Migration / DDL Connection (Role: safe_exam_dev - schema owner)
  MIGRATION_POSTGRES_USER: z.string().default('safe_exam_dev'),
  MIGRATION_POSTGRES_PASSWORD: z.string().default('safe_exam_dev_secret_change_me'),
  MIGRATION_DATABASE_URL: z.string().optional(),

  // Redis
  REDIS_HOST: z.string().default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().positive().default(6379),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),

  // Secrets
  JWT_ACCESS_SECRET: z
    .string()
    .min(32)
    .default('development_access_secret_key_minimum_32_characters_long'),
  JWT_REFRESH_SECRET: z
    .string()
    .min(32)
    .default('development_refresh_secret_key_minimum_32_characters_long'),
  JWT_ACCESS_EXPIRY: z.string().default('15m'),
  JWT_REFRESH_EXPIRY: z.string().default('7d'),

  // Storage Vault
  STORAGE_VAULT_PATH: z.string().default('./storage/vault'),
  STORAGE_TEMP_PATH: z.string().default('./storage/staging'),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment variables encountered during startup:');
  // eslint-disable-next-line no-console
  console.error(JSON.stringify(parsedEnv.error.format(), null, 2));
  process.exit(1);
}

export const env = parsedEnv.data;
