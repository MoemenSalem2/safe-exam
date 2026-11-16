import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

describe('Backend Infrastructure & Health Endpoint Smoke Tests', () => {
  const app = createApp();

  it('GET /api/v1/health should respond with valid health status payload', async () => {
    const res = await request(app).get('/api/v1/health');

    // Responds with 200 (if DB connected) or 503 (if DB offline in test environment)
    expect([200, 503]).toContain(res.status);
    expect(res.body).toHaveProperty('status');
    expect(['ok', 'degraded']).toContain(res.body.status);
    expect(res.body).toHaveProperty('timestamp');
    expect(res.body).toHaveProperty('uptime');
    expect(res.body).toHaveProperty('version');
    expect(res.body).toHaveProperty('services');
    expect(res.body.services).toHaveProperty('database');

    // Strictly ensure no sensitive secrets or filesystem paths leak
    const bodyStr = JSON.stringify(res.body);
    expect(bodyStr).not.toContain('password');
    expect(bodyStr).not.toContain('secret');
    expect(bodyStr).not.toContain('safe_exam_dev_secret');
    expect(bodyStr).not.toContain('C:\\');
    expect(bodyStr).not.toContain('F:\\');
  });

  it('GET /api/v1/non-existent should return 404 with standardized error schema', async () => {
    const res = await request(app).get('/api/v1/non-existent');

    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('error');
    expect(res.body.error).toHaveProperty('code', 'ROUTE_NOT_FOUND');
    expect(res.body.error).toHaveProperty('message');
    expect(res.body.error).toHaveProperty('timestamp');
  });

  it('GET /api/v1/auth/login placeholder should return 501 Not Implemented', async () => {
    const res = await request(app).get('/api/v1/auth/login');

    expect(res.status).toBe(501);
    expect(res.body).toHaveProperty('error');
    expect(res.body.error.code).toBe('NOT_YET_IMPLEMENTED');
  });
});
