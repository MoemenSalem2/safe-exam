import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Role } from '@safe-exam/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { pool, migrationPool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { ssoService } from '../src/modules/auth/sso.service.js';
import { emailService } from '../src/services/email.service.js';
import { normalizeMetricRoute } from '../src/modules/metrics/metrics.service.js';
import {
  attachProctoringWebSocketServer,
  closeProctoringWebSocketServer,
  publishProctoringEvent,
} from '../src/modules/proctoring/proctoring.ws.js';

describe('Wave 2 Enterprise Features (Password Reset, OIDC SSO, Metrics, WS Proctoring)', () => {
  const app = createApp();
  const createdUserIds: string[] = [];
  const createdExamIds: string[] = [];
  const originalEnv = { ...process.env };

  afterAll(async () => {
    process.env = { ...originalEnv };
    ssoService.clearCaches();
    await closeProctoringWebSocketServer();

    for (const examId of createdExamIds) {
      await migrationPool.query(`DELETE FROM exams WHERE id = $1;`, [examId]);
    }
    for (const userId of createdUserIds) {
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      try {
        await migrationPool.query(`DELETE FROM audit_logs WHERE actor_id = $1 OR target_id = $2;`, [
          userId,
          userId,
        ]);
      } finally {
        await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');
      }
      await migrationPool.query(`DELETE FROM password_reset_tokens WHERE user_id = $1;`, [userId]);
      await migrationPool.query(`DELETE FROM sso_identities WHERE user_id = $1;`, [userId]);
      await migrationPool.query(`DELETE FROM refresh_tokens WHERE user_id = $1;`, [userId]);
      await migrationPool.query(`DELETE FROM user_roles WHERE user_id = $1;`, [userId]);
      await migrationPool.query(`DELETE FROM users WHERE id = $1;`, [userId]);
    }
  });

  beforeAll(() => {
    emailService.clearPreviews();
  });

  it('Password reset: enumeration-safe forgot-password, single-use reset, expired guard, and session revocation', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const email = `pwreset-${suffix}@test.local`;
    const initialPw = 'Initial!Pass1234';
    const nextPw = 'Updated!Pass5678';
    const hash = await authService.hashPassword(initialPw);

    const userRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, $2, 'Reset', 'Tester', TRUE)
       RETURNING id;`,
      [email, hash]
    );
    const userId = userRes.rows[0].id;
    createdUserIds.push(userId);
    await migrationPool.query(`SELECT assign_student_role($1);`, [userId]);

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: initialPw });
    expect(loginRes.status).toBe(200);
    const oldAccessToken = loginRes.body.access_token as string;
    const oldCookie = loginRes.headers['set-cookie'] as string[];
    expect(oldCookie?.length).toBeGreaterThan(0);

    const missingEmailRes = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: `nobody-${suffix}@test.local` });
    const existingEmailRes = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email });

    expect(missingEmailRes.status).toBe(200);
    expect(existingEmailRes.status).toBe(200);
    expect(missingEmailRes.body).toEqual(existingEmailRes.body);
    expect(emailService.getPreviewMetadata().some(m => m.to === email)).toBe(true);

    // Insert a known active token hash and an expired token hash for deterministic verification.
    const rawValidToken = crypto.randomBytes(32).toString('base64url');
    const validHash = crypto.createHash('sha256').update(rawValidToken).digest('hex');
    await pool.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, requested_ip)
       VALUES ($1, $2, NOW() + INTERVAL '30 minutes', '127.0.0.1'::inet);`,
      [userId, validHash]
    );

    const rawExpiredToken = crypto.randomBytes(32).toString('base64url');
    const expiredHash = crypto.createHash('sha256').update(rawExpiredToken).digest('hex');
    await pool.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_at, requested_ip)
       VALUES ($1, $2, NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '35 minutes', '127.0.0.1'::inet);`,
      [userId, expiredHash]
    );

    const expiredRes = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: rawExpiredToken, new_password: nextPw });
    expect(expiredRes.status).toBe(400);
    expect(expiredRes.body.error.code).toBe('INVALID_RESET_TOKEN');

    const resetRes = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: rawValidToken, new_password: nextPw });
    expect(resetRes.status).toBe(200);

    // Replaying the consumed token must fail.
    const replayRes = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: rawValidToken, new_password: 'Another!Password99' });
    expect(replayRes.status).toBe(400);
    expect(replayRes.body.error.code).toBe('INVALID_RESET_TOKEN');

    // Old access token and refresh cookie must be revoked.
    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${oldAccessToken}`);
    expect(meRes.status).toBe(401);

    const trustedOrigin = env.CORS_ORIGIN.split(',')[0]?.trim() || 'http://localhost:5173';
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', trustedOrigin)
      .set('Cookie', oldCookie);
    expect(refreshRes.status).toBe(403);
    expect(refreshRes.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    const newLoginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: nextPw });
    expect(newLoginRes.status).toBe(200);
  });

  it('OIDC SSO: returns disabled 503 by default, then verifies full PKCE/state/nonce/JWKS flow', async () => {
    delete process.env.OIDC_ENABLED;
    ssoService.clearCaches();

    const disabledCfg = await request(app).get('/api/v1/auth/sso/config');
    expect(disabledCfg.status).toBe(200);
    expect(disabledCfg.body.enabled).toBe(false);
    expect(disabledCfg.body.login_url).toBeNull();

    const disabledLogin = await request(app).get('/api/v1/auth/sso/login');
    expect(disabledLogin.status).toBe(503);
    expect(disabledLogin.body.error.code).toBe('SSO_DISABLED');

    const disabledCallback = await request(app).get('/api/v1/auth/sso/callback?code=x&state=y');
    expect(disabledCallback.status).toBe(503);

    const suffix = crypto.randomUUID().slice(0, 8);
    const email = `sso-${suffix}@univ.edu`;
    const sub = `idp-sub-${suffix}`;
    const userRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'placeholder-hash', 'SSO', 'User', TRUE)
       RETURNING id;`,
      [email]
    );
    const userId = userRes.rows[0].id;
    createdUserIds.push(userId);
    await migrationPool.query(`SELECT assign_student_role($1);`, [userId]);

    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'mock-kid-1';
    jwk.use = 'sig';
    jwk.alg = 'RS256';

    let lastNonce = '';
    let lastCodeChallenge = '';
    let issuer = '';

    const mockIdp = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', issuer);
      if (url.pathname === '/.well-known/openid-configuration') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
          })
        );
        return;
      }
      if (url.pathname === '/jwks') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
        }
        const form = new URLSearchParams(body);
        const verifier = form.get('code_verifier') || '';
        const computed = crypto.createHash('sha256').update(verifier).digest('base64url');
        if (computed !== lastCodeChallenge) {
          res.writeHead(400);
          res.end('PKCE mismatch');
          return;
        }
        const idToken = await new SignJWT({
          email,
          email_verified: true,
          nonce: lastNonce,
        })
          .setProtectedHeader({ alg: 'RS256', kid: 'mock-kid-1' })
          .setIssuer(issuer)
          .setAudience('safeexam-test-client')
          .setSubject(sub)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id_token: idToken }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>(resolve => mockIdp.listen(0, '127.0.0.1', () => resolve()));
    const idpPort = (mockIdp.address() as AddressInfo).port;
    issuer = `http://127.0.0.1:${idpPort}`;

    try {
      process.env.OIDC_ENABLED = 'true';
      process.env.OIDC_PROVIDER_NAME = 'Mock Univ SSO';
      process.env.OIDC_ISSUER_URL = issuer;
      process.env.OIDC_CLIENT_ID = 'safeexam-test-client';
      process.env.OIDC_CLIENT_SECRET = 'mock-secret';
      process.env.OIDC_REDIRECT_URI = 'http://127.0.0.1:4000/api/v1/auth/sso/callback';
      process.env.OIDC_ALLOWED_EMAIL_DOMAINS = 'univ.edu';
      process.env.SSO_AUTO_PROVISION = 'false';
      ssoService.clearCaches();

      const cfgRes = await request(app).get('/api/v1/auth/sso/config');
      expect(cfgRes.status).toBe(200);
      expect(cfgRes.body.enabled).toBe(true);
      expect(cfgRes.body.login_url).toBe('/api/v1/auth/sso/login');

      const loginRes = await request(app).get('/api/v1/auth/sso/login');
      expect(loginRes.status).toBe(302);
      const authRedirect = new URL(loginRes.headers.location as string);
      const state = authRedirect.searchParams.get('state') || '';
      lastNonce = authRedirect.searchParams.get('nonce') || '';
      lastCodeChallenge = authRedirect.searchParams.get('code_challenge') || '';
      expect(authRedirect.searchParams.get('code_challenge_method')).toBe('S256');

      const cbRes = await request(app).get(
        `/api/v1/auth/sso/callback?code=mock-code&state=${encodeURIComponent(state)}`
      );
      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.location).toMatch(/\/auth\/sso\/callback$/);
      expect(cbRes.headers.location).not.toContain('token=');
      expect((cbRes.headers['set-cookie'] as string[])?.length).toBeGreaterThan(0);

      const linked = await pool.query<{ user_id: string }>(
        `SELECT user_id FROM sso_identities WHERE subject = $1;`,
        [sub]
      );
      expect(linked.rows[0]?.user_id).toBe(userId);
    } finally {
      await new Promise<void>(resolve => mockIdp.close(() => resolve()));
      delete process.env.OIDC_ENABLED;
      ssoService.clearCaches();
    }
  });

  it('Prometheus metrics: rejects unauth 401, serves valid metrics with Bearer token, normalizes routes', async () => {
    expect(
      normalizeMetricRoute(
        '/api/v1/recordings/00000000-0000-4000-8000-000000000000/stream?token=xyz'
      )
    ).toBe('/api/v1/recordings/:id/stream');

    process.env.METRICS_TOKEN = 'test-metrics-secret-token-value';
    try {
      const unauth = await request(app).get('/api/v1/metrics');
      expect(unauth.status).toBe(401);

      const wrong = await request(app)
        .get('/api/v1/metrics')
        .set('Authorization', 'Bearer wrong-token');
      expect(wrong.status).toBe(401);

      const ok = await request(app)
        .get('/api/v1/metrics')
        .set('Authorization', 'Bearer test-metrics-secret-token-value');
      expect(ok.status).toBe(200);
      expect(ok.text).toContain('safeexam_http_requests_total');
      expect(ok.text).toContain('safeexam_service_up{service="database"}');
      expect(ok.text).toContain('safeexam_active_attempts');
    } finally {
      delete process.env.METRICS_TOKEN;
    }
  });

  it('Live WebSocket proctoring: rejects invalid/reused ticket and delivers live structured events', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const instRes = await migrationPool.query<{ id: string; token_version: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'dummy-hash', 'Proctor', 'Owner', TRUE)
       RETURNING id, token_version;`,
      [`inst-ws-${suffix}@test.local`]
    );
    const instructorId = instRes.rows[0].id;
    createdUserIds.push(instructorId);
    await migrationPool.query(`SELECT assign_privileged_role($1, 'INSTRUCTOR');`, [instructorId]);

    const examRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO exams (
         instructor_id, title, duration_minutes, passing_score, max_attempts,
         start_window, end_window, is_published, require_recording
       )
       VALUES ($1, $2, 60, 50, 1, NOW(), NOW() + INTERVAL '2 hours', TRUE, FALSE)
       RETURNING id;`,
      [instructorId, `WS Test Exam ${suffix}`]
    );
    const examId = examRes.rows[0].id;
    createdExamIds.push(examId);

    const token = authService.generateAccessToken({
      id: instructorId,
      email: `inst-ws-${suffix}@test.local`,
      roles: [Role.INSTRUCTOR],
      token_version: parseInt(instRes.rows[0].token_version, 10),
    });

    const server = http.createServer(app);
    attachProctoringWebSocketServer(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    try {
      // Invalid ticket rejected before upgrade.
      const invalidStatus = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws/proctoring?ticket=bad-ticket`);
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode || 0));
        ws.on('open', () => reject(new Error('Should not have opened')));
      });
      expect(invalidStatus).toBe(401);

      const ticketRes = await request(app)
        .post('/api/v1/proctoring/ws-ticket')
        .set('Authorization', `Bearer ${token}`)
        .send({ exam_id: examId });
      expect(ticketRes.status).toBe(200);
      const ticket = ticketRes.body.ticket as string;

      const messages: Array<{ type: string; exam_id?: string }> = [];
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/api/v1/ws/proctoring?ticket=${encodeURIComponent(ticket)}`
      );

      const receivedTwo = new Promise<void>((resolve, reject) => {
        ws.on('error', reject);
        ws.on('message', data => {
          messages.push(JSON.parse(data.toString()) as { type: string; exam_id?: string });
          if (messages.length >= 2) {
            resolve();
          }
        });
      });

      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => resolve());
        ws.on('error', reject);
      });

      await publishProctoringEvent(examId, {
        type: 'ATTEMPT_STATUS',
        exam_id: examId,
        attempt_id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        payload: { status: 'IN_PROGRESS', event: 'ATTEMPT_STARTED' },
      });

      await receivedTwo;
      expect(messages[0]?.type).toBe('PROCTOR_CONNECTED');
      expect(messages[1]?.type).toBe('ATTEMPT_STATUS');
      expect(messages[1]?.exam_id).toBe(examId);

      // Reusing the same ticket must be rejected.
      const reusedStatus = await new Promise<number>((resolve, reject) => {
        const ws2 = new WebSocket(
          `ws://127.0.0.1:${port}/api/v1/ws/proctoring?ticket=${encodeURIComponent(ticket)}`
        );
        ws2.on('unexpected-response', (_req, res) => resolve(res.statusCode || 0));
        ws2.on('open', () => reject(new Error('Reused ticket should not open')));
      });
      expect(reusedStatus).toBe(401);

      ws.close();
    } finally {
      await closeProctoringWebSocketServer();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
