import { z } from 'zod';
import dotenv from 'dotenv';
import path from 'path';
import { validateJwtSecretStrength, validateMfaEncryptionKey } from './jwtKeyValidator.js';

// Load .env file from workspace root or current directory
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().positive().default(4000),
    CORS_ORIGIN: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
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
    JWT_ACCESS_EXPIRY: z.string().default('15m'),
    JWT_REFRESH_EXPIRY: z.string().default('7d'),
    JWT_ISSUER: z.string().default('safe-exam-platform'),
    JWT_AUDIENCE: z.string().default('safe-exam-api'),

    // Storage Vault
    STORAGE_VAULT_PATH: z.string().default('./storage/vault'),
    STORAGE_TEMP_PATH: z.string().default('./storage/staging'),

    // Media Playback Ephemeral Token Signing Secret
    MEDIA_PLAYBACK_SIGNING_SECRET: z
      .string()
      .min(32)
      .default('development_media_playback_signing_secret_32chars'),

    // Multi-Factor Authentication Secrets (AES-256-GCM Envelope Encryption)
    MFA_ENCRYPTION_KEY_PRIMARY: z
      .string()
      .min(32)
      .default('development_mfa_encryption_key_primary_32bytes_canonical'),
    MFA_ENCRYPTION_KEY_RING: z.string().default(''),

    // Trusted Reverse Proxy Configuration (IPs or CIDR subnets)
    TRUSTED_PROXY_IPS: z.string().default(''),

    // Deployment-level Institutional Privacy Gate Authorization Switch (must default to false)
    ALLOW_PRIVACY_GATE_ACTIVATION: z.enum(['true', 'false']).default('false'),

    // Testing-only local on-device face/phone detection switch (never enables recording/upload)
    ALLOW_LOCAL_TESTING_DETECTION: z.enum(['true', 'false']).default('false'),

    // SMTP Email Transport (blank SMTP_HOST selects safe local preview/log transport)
    SMTP_HOST: z.string().default(''),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: z.enum(['true', 'false']).default('false'),
    SMTP_USER: z.string().default(''),
    SMTP_PASS: z.string().default(''),
    SMTP_FROM: z.string().default('no-reply@safeexam.local'),
    APP_PUBLIC_URL: z.string().default('http://localhost:5173'),

    // Prometheus Metrics Scrape Token (empty keeps /api/v1/metrics fail-closed outside internal auth)
    METRICS_TOKEN: z.string().default(''),

    // OIDC / University SSO (disabled by default, fail-closed auto-provisioning)
    OIDC_ENABLED: z.enum(['true', 'false']).default('false'),
    OIDC_PROVIDER_NAME: z.string().default('Institutional SSO'),
    OIDC_ISSUER_URL: z.string().default(''),
    OIDC_CLIENT_ID: z.string().default(''),
    OIDC_CLIENT_SECRET: z.string().default(''),
    OIDC_REDIRECT_URI: z.string().default(''),
    OIDC_ALLOWED_EMAIL_DOMAINS: z.string().default(''),
    SSO_AUTO_PROVISION: z.enum(['true', 'false']).default('false'),
  })
  .refine(
    data => {
      const isProd = data.NODE_ENV === 'production';
      const accessCheck = validateJwtSecretStrength(data.JWT_ACCESS_SECRET, isProd);
      return accessCheck.valid;
    },
    {
      message:
        "Production JWT_ACCESS_SECRET must be a canonically encoded, unpadded base64url string providing at least 32 bytes (256 bits) of key material (e.g. node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\")",
      path: ['JWT_ACCESS_SECRET'],
    }
  )
  .refine(
    data => {
      const isProd = data.NODE_ENV === 'production';
      const mediaCheck = validateJwtSecretStrength(data.MEDIA_PLAYBACK_SIGNING_SECRET, isProd);
      return mediaCheck.valid;
    },
    {
      message:
        "Production MEDIA_PLAYBACK_SIGNING_SECRET must be a canonically encoded, unpadded base64url string providing at least 32 bytes (256 bits) of key material (e.g. node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\")",
      path: ['MEDIA_PLAYBACK_SIGNING_SECRET'],
    }
  )
  .refine(
    data => {
      const isProd = data.NODE_ENV === 'production';
      const mfaCheck = validateMfaEncryptionKey(data.MFA_ENCRYPTION_KEY_PRIMARY, isProd);
      return mfaCheck.valid;
    },
    {
      message:
        "Production MFA_ENCRYPTION_KEY_PRIMARY must be a canonically encoded, unpadded base64url string providing at least 32 bytes (256 bits) of key material (e.g. node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\")",
      path: ['MFA_ENCRYPTION_KEY_PRIMARY'],
    }
  )
  .refine(
    data => {
      if (data.NODE_ENV !== 'production') return true;
      const devDefaults = [
        'safe_exam_app_runtime_secret',
        'safe_exam_dev_secret_change_me',
        'changeme',
        'password',
      ];
      const hasDefaultUrlPassword = (rawUrl?: string): boolean => {
        if (!rawUrl) return false;
        try {
          const parsed = new URL(rawUrl);
          return devDefaults.includes(decodeURIComponent(parsed.password));
        } catch {
          return true;
        }
      };
      return (
        !devDefaults.includes(data.POSTGRES_PASSWORD) &&
        !devDefaults.includes(data.MIGRATION_POSTGRES_PASSWORD) &&
        !hasDefaultUrlPassword(data.DATABASE_URL) &&
        !hasDefaultUrlPassword(data.MIGRATION_DATABASE_URL)
      );
    },
    {
      message:
        'Production POSTGRES_PASSWORD and MIGRATION_POSTGRES_PASSWORD must not use default development passwords',
      path: ['POSTGRES_PASSWORD'],
    }
  );

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment variables encountered during startup:');
  // eslint-disable-next-line no-console
  console.error(JSON.stringify(parsedEnv.error.format(), null, 2));
  process.exit(1);
}

export const env = parsedEnv.data;
