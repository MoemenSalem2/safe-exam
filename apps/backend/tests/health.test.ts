import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

describe('Backend Infrastructure & Health Endpoint Smoke Tests', () => {
  const app = createApp();

  it('GET /api/v1/health should respond with valid health status payload and HTTP 200 OK', async () => {
    const res = await request(app).get('/api/v1/health');

    // Responds with HTTP 200 OK when database is healthy
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body).toHaveProperty('timestamp');
    expect(res.body).toHaveProperty('uptime');
    expect(res.body).toHaveProperty('version');
    expect(res.body).toHaveProperty('services');
    expect(res.body.services.database).toBe('connected');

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

  it('GET /api/v1/recordings requires authentication and returns 401 Unauthorized without token', async () => {
    const res = await request(app).get('/api/v1/recordings');

    expect(res.status).toBe(401);
    expect(res.body).toHaveProperty('error');
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('GET /api/v1/attempts requires authentication and returns 401 Unauthorized without token', async () => {
    const res = await request(app).get('/api/v1/attempts');

    expect(res.status).toBe(401);
  });

  it('GET /api/v1/exams requires authentication and returns 401 Unauthorized without token', async () => {
    const res = await request(app).get('/api/v1/exams');

    expect(res.status).toBe(401);
    expect(res.body).toHaveProperty('error');
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});
