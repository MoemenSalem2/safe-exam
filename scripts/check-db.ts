/**
 * PostgreSQL Database Connection Ping Utility (Read-Only)
 *
 * Usage: npx tsx scripts/check-db.ts
 *
 * Purpose: Tests connection pool reachability and reports round-trip latency.
 * Credentials are read exclusively from environment variables.
 * No connection strings or secrets are printed.
 */
import { checkDatabaseConnection, closeDatabasePool } from '../apps/backend/src/config/database.js';

async function main() {
  // eslint-disable-next-line no-console
  console.log('Testing PostgreSQL connectivity via connection pool...');
  const result = await checkDatabaseConnection();
  if (result.connected) {
    // eslint-disable-next-line no-console
    console.log(`Database connected successfully! Round-trip latency: ${result.latencyMs}ms`);
  } else {
    // eslint-disable-next-line no-console
    console.warn(`Database connection failed: ${result.error}`);
    // eslint-disable-next-line no-console
    console.warn('Note: In development, run "npm run docker:up" to start PostgreSQL 16.');
  }
  await closeDatabasePool();
}

main().catch(err => {
  // eslint-disable-next-line no-console
  console.error('Unexpected error checking database:', err);
  process.exit(1);
});
