import { describe, it, expect, afterAll } from 'vitest';
import { checkDatabaseConnection, closeDatabasePool } from '../src/config/database.js';

describe('Database Connection Pool Smoke Test', () => {
  afterAll(async () => {
    await closeDatabasePool();
  });

  it('checkDatabaseConnection should return connected status with safe_exam_app runtime role', async () => {
    const status = await checkDatabaseConnection();

    expect(status.connected).toBe(true);
    expect(status.latencyMs).toBeGreaterThanOrEqual(0);
    expect(status.currentUser).toBe('safe_exam_app');
    expect(status.error).toBeUndefined();
  });
});
