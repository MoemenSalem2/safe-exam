import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type pg from 'pg';
import { migrationPool, closeDatabasePool } from './database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface MigrationResult {
  appliedCount: number;
  appliedFiles: string[];
  totalFiles: number;
}

export async function runMigrations(targetPool?: pg.Pool): Promise<MigrationResult> {
  const activePool = targetPool || migrationPool;
  const migrationsDir = path.resolve(__dirname, '../../migrations');

  if (!fs.existsSync(migrationsDir)) {
    // eslint-disable-next-line no-console
    console.log(`Migrations directory not found at ${migrationsDir}`);
    return { appliedCount: 0, appliedFiles: [], totalFiles: 0 };
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter(file => file.endsWith('.sql'))
    .sort();

  if (files.length === 0) {
    // eslint-disable-next-line no-console
    console.log('No migration files found to execute.');
    return { appliedCount: 0, appliedFiles: [], totalFiles: 0 };
  }

  const client = await activePool.connect();
  let advisoryLockAcquired = false;

  try {
    // Acquire a session-level advisory lock to serialize concurrent migration runs
    await client.query("SELECT pg_advisory_lock(hashtext('safe_exam_migrations'))");
    advisoryLockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL UNIQUE,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const { rows: appliedRows } = await client.query<{ name: string }>(
      'SELECT name FROM _migrations ORDER BY id ASC'
    );
    const appliedSet = new Set(appliedRows.map(r => r.name));

    const appliedFiles: string[] = [];
    for (const file of files) {
      if (!appliedSet.has(file)) {
        // eslint-disable-next-line no-console
        console.log(`Applying migration: ${file}...`);
        const filePath = path.join(migrationsDir, file);
        const sql = fs.readFileSync(filePath, 'utf-8');

        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO _migrations (name) VALUES ($1)', [file]);
          await client.query('COMMIT');
          // eslint-disable-next-line no-console
          console.log(`Successfully applied: ${file}`);
          appliedFiles.push(file);
        } catch (err) {
          await client.query('ROLLBACK');
          // eslint-disable-next-line no-console
          console.error(`Migration failed on file: ${file}`, err);
          throw err;
        }
      }
    }

    if (appliedFiles.length === 0) {
      // eslint-disable-next-line no-console
      console.log('All migrations are up to date. (0 migrations pending)');
    } else {
      // eslint-disable-next-line no-console
      console.log(`Applied ${appliedFiles.length} migration(s) successfully.`);
    }

    return {
      appliedCount: appliedFiles.length,
      appliedFiles,
      totalFiles: files.length,
    };
  } finally {
    if (advisoryLockAcquired) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtext('safe_exam_migrations'))");
      } catch (unlockErr) {
        // eslint-disable-next-line no-console
        console.error('Failed to release migration advisory lock:', unlockErr);
      }
    }
    client.release();
  }
}

// Allow direct CLI invocation
if (process.argv[1] === __filename) {
  runMigrations()
    .then(async () => {
      await closeDatabasePool();
      process.exit(0);
    })
    .catch(async err => {
      // eslint-disable-next-line no-console
      console.error('Fatal migration error:', err);
      await closeDatabasePool();
      process.exit(1);
    });
}
