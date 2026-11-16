import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool, closeDatabasePool } from './database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations(): Promise<void> {
  const migrationsDir = path.resolve(__dirname, '../../migrations');

  if (!fs.existsSync(migrationsDir)) {
    // eslint-disable-next-line no-console
    console.log(`Migrations directory not found at ${migrationsDir}`);
    return;
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter(file => file.endsWith('.sql'))
    .sort();

  if (files.length === 0) {
    // eslint-disable-next-line no-console
    console.log('No migration files found to execute.');
    return;
  }

  const client = await pool.connect();
  try {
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

    let executedCount = 0;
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
          executedCount++;
        } catch (err) {
          await client.query('ROLLBACK');
          // eslint-disable-next-line no-console
          console.error(`Migration failed on file: ${file}`, err);
          throw err;
        }
      }
    }

    if (executedCount === 0) {
      // eslint-disable-next-line no-console
      console.log('All migrations are up to date. (0 migrations pending)');
    } else {
      // eslint-disable-next-line no-console
      console.log(`Applied ${executedCount} migration(s) successfully.`);
    }
  } finally {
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
