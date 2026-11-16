/**
 * PostgreSQL Schema & Migration Inspection Utility (Read-Only)
 *
 * Usage: npx tsx scripts/inspect-db.ts
 *
 * Purpose: Inspects active PostgreSQL schema tables, installed extensions,
 * applied migrations, and verifies absence of premature domain objects.
 * Credentials are read exclusively from environment variables.
 * No connection strings or secrets are printed.
 */
import { pool, closeDatabasePool } from '../apps/backend/src/config/database.js';

async function inspectDb() {
  const client = await pool.connect();
  try {
    // eslint-disable-next-line no-console
    console.log('=== 1. TABLES IN PUBLIC SCHEMA ===');
    const { rows: tables } = await client.query(`
      SELECT table_schema, table_name, table_type 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      ORDER BY table_name;
    `);
    // eslint-disable-next-line no-console
    console.table(tables);

    // eslint-disable-next-line no-console
    console.log('\n=== 2. EXTENSIONS INSTALLED ===');
    const { rows: extensions } = await client.query(`
      SELECT extname, extversion FROM pg_extension;
    `);
    // eslint-disable-next-line no-console
    console.table(extensions);

    // eslint-disable-next-line no-console
    console.log('\n=== 3. _MIGRATIONS TABLE CONTENTS ===');
    const { rows: migrations } = await client.query(`
      SELECT id, name, applied_at FROM _migrations ORDER BY id ASC;
    `);
    // eslint-disable-next-line no-console
    console.table(migrations);

    // eslint-disable-next-line no-console
    console.log('\n=== 4. DOMAIN TABLES CHECK ===');
    const domainTables = [
      'users',
      'roles',
      'user_roles',
      'exams',
      'questions',
      'exam_attempts',
      'attempt_answers',
      'exam_recordings',
      'risk_assessments',
    ];
    const foundDomain = tables.filter(t => domainTables.includes(t.table_name));
    // eslint-disable-next-line no-console
    console.log('Domain tables found (expected 0):', foundDomain.length);
  } finally {
    client.release();
    await closeDatabasePool();
  }
}

inspectDb().catch(err => {
  // eslint-disable-next-line no-console
  console.error('Inspection failed:', err);
  process.exit(1);
});
