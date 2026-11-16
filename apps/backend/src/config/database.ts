import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;

// 1. Application Runtime Connection Pool (Role: safe_exam_app - least privilege)
const runtimeConnectionString =
  env.DATABASE_URL ||
  `postgresql://${encodeURIComponent(env.POSTGRES_USER)}:${encodeURIComponent(env.POSTGRES_PASSWORD)}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${env.POSTGRES_DB}`;

export const pool = new Pool({
  connectionString: runtimeConnectionString,
  min: env.DATABASE_POOL_MIN,
  max: env.DATABASE_POOL_MAX,
  statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', err => {
  // eslint-disable-next-line no-console
  console.error('Unexpected idle client error in PostgreSQL runtime connection pool:', err.message);
});

// 2. Migration Execution Pool (Role: safe_exam_dev - schema owner / DDL)
const migrationConnectionString =
  env.MIGRATION_DATABASE_URL ||
  `postgresql://${encodeURIComponent(env.MIGRATION_POSTGRES_USER)}:${encodeURIComponent(env.MIGRATION_POSTGRES_PASSWORD)}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${env.POSTGRES_DB}`;

export const migrationPool = new Pool({
  connectionString: migrationConnectionString,
  min: 1,
  max: 5,
  statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

migrationPool.on('error', err => {
  // eslint-disable-next-line no-console
  console.error(
    'Unexpected idle client error in PostgreSQL migration connection pool:',
    err.message
  );
});

export async function checkDatabaseConnection(): Promise<{
  connected: boolean;
  latencyMs?: number;
  currentUser?: string;
  error?: string;
}> {
  const start = Date.now();
  try {
    const client = await pool.connect();
    try {
      const res = await client.query<{ current_user: string }>('SELECT current_user');
      const latencyMs = Date.now() - start;
      return { connected: true, latencyMs, currentUser: res.rows[0].current_user };
    } finally {
      client.release();
    }
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown database error';
    return { connected: false, error: errorMessage };
  }
}

export async function closeDatabasePool(): Promise<void> {
  await Promise.all([pool.end(), migrationPool.end()]);
}
