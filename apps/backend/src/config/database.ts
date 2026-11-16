import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;

const connectionString =
  env.DATABASE_URL ||
  `postgresql://${encodeURIComponent(env.POSTGRES_USER)}:${encodeURIComponent(env.POSTGRES_PASSWORD)}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${env.POSTGRES_DB}`;

export const pool = new Pool({
  connectionString,
  min: env.DATABASE_POOL_MIN,
  max: env.DATABASE_POOL_MAX,
  statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', err => {
  // eslint-disable-next-line no-console
  console.error('Unexpected idle client error in PostgreSQL connection pool:', err.message);
});

export async function checkDatabaseConnection(): Promise<{
  connected: boolean;
  latencyMs?: number;
  error?: string;
}> {
  const start = Date.now();
  try {
    const client = await pool.connect();
    try {
      await client.query('SELECT 1 AS healthcheck');
      const latencyMs = Date.now() - start;
      return { connected: true, latencyMs };
    } finally {
      client.release();
    }
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown database error';
    return { connected: false, error: errorMessage };
  }
}

export async function closeDatabasePool(): Promise<void> {
  await pool.end();
}
