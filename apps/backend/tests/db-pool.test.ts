import { describe, it, expect, afterAll } from 'vitest';
import { checkDatabaseConnection, closeDatabasePool } from '../src/config/database.js';

describe('Database Connection Pool Smoke Test', () => {
  afterAll(async () => {
    await closeDatabasePool();
  });

  it('checkDatabaseConnection should return a structured status object without uncaught errors', async () => {
    const status = await checkDatabaseConnection();

    expect(typeof status.connected).toBe('boolean');
    if (status.connected) {
      expect(status.latencyMs).toBeGreaterThanOrEqual(0);
      expect(status.error).toBeUndefined();
    } else {
      expect(status.error).toBeDefined();
      expect(typeof status.error).toBe('string');
    }
  });
});
