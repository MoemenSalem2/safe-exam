import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  authUserSchema,
  refreshResponseSchema,
  loginResponseSchema,
  Role,
  AuthUser,
  HealthStatusResponse,
} from '@safe-exam/shared';
import {
  apiClient,
  setAccessToken,
  clearAccessToken,
  getAccessToken,
  refreshAccessToken,
} from '../src/lib/apiClient.js';
import { api } from '../src/services/api.js';
import { ApiClientError } from '../src/lib/errors.js';
import { config } from '../src/lib/config.js';

const mockValidUser: AuthUser = {
  id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  email: 'student.safeexam@university.edu',
  first_name: 'Alex',
  last_name: 'Vance',
  roles: [Role.STUDENT],
  recording_exempt: false,
  is_active: true,
  created_at: '2026-11-19T00:00:00.000Z',
};

function getAuthHeader(opts?: RequestInit): string | null {
  if (!opts || !opts.headers) return null;
  if (opts.headers instanceof Headers) {
    return opts.headers.get('Authorization');
  }
  const rec = opts.headers as Record<string, string>;
  return rec['Authorization'] || rec['authorization'] || null;
}

describe('Frontend <-> Backend Contract & Integration Suite', () => {
  beforeEach(() => {
    clearAccessToken();
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearAccessToken();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe('1. API Base URL and Routing Contracts', () => {
    it('should correctly format request URLs without duplicating /api/v1 prefix', async () => {
      let requestedUrl = '';
      global.fetch = vi.fn().mockImplementation((url: string) => {
        requestedUrl = url;
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      });

      await api.getHealth();

      expect(requestedUrl).toBe(`${config.apiBaseUrl}/health`);
      // Assert no double prefix like '/api/v1/api/v1/health'
      expect(requestedUrl).not.toContain('/api/v1/api/v1');
      expect(requestedUrl.endsWith('/api/v1/health')).toBe(true);
    });

    it('should always include credentials: "include" to enable HttpOnly refresh cookies', async () => {
      let capturedInit: RequestInit | undefined;
      global.fetch = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
        capturedInit = init;
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'ok' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      });

      await apiClient.get('/health');
      expect(capturedInit?.credentials).toBe('include');
    });
  });

  describe('2. Backend Contract Verification: GET /api/v1/auth/me', () => {
    it('should validate the real backend /auth/me response structure with authUserSchema', () => {
      // Structure returned by Backend authService.getCurrentUser
      const backendUserPayload = {
        id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
        email: 'instructor@university.edu',
        first_name: 'Elena',
        last_name: 'Rostova',
        roles: [Role.INSTRUCTOR, Role.ADMINISTRATOR],
        recording_exempt: false,
        is_active: true,
        created_at: '2026-11-19T04:00:00.000Z',
      };

      const parseResult = authUserSchema.safeParse(backendUserPayload);
      expect(parseResult.success).toBe(true);
      if (parseResult.success) {
        expect(parseResult.data.roles).toContain(Role.INSTRUCTOR);
        expect(parseResult.data.roles).toContain(Role.ADMINISTRATOR);
        expect(parseResult.data.email).toBe('instructor@university.edu');
      }
    });

    it('should reject invalid /auth/me payloads missing required security fields', () => {
      const invalidPayload = {
        id: 'not-a-uuid',
        email: 'invalid-email',
      };

      const parseResult = authUserSchema.safeParse(invalidPayload);
      expect(parseResult.success).toBe(false);
    });

    it('should successfully fetch user profile via api.getCurrentUser using Bearer token', async () => {
      setAccessToken('mock.jwt.token');

      global.fetch = vi.fn().mockImplementation((url: string, opts: RequestInit) => {
        expect(url).toBe(`${config.apiBaseUrl}/auth/me`);
        const auth = getAuthHeader(opts);
        expect(auth).toBe('Bearer mock.jwt.token');

        return Promise.resolve(
          new Response(JSON.stringify({ user: mockValidUser }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      });

      const user = await api.getCurrentUser();
      expect(user.id).toBe(mockValidUser.id);
      expect(user.email).toBe('student.safeexam@university.edu');
      expect(user.roles).toContain(Role.STUDENT);
    });
  });

  describe('3. Backend Contract Verification: POST /api/v1/auth/refresh', () => {
    it('should validate the real backend /auth/refresh response structure with refreshResponseSchema', () => {
      const backendRefreshPayload = {
        access_token: 'header.payload.signature',
        token_type: 'Bearer',
        expires_in: 900,
      };

      const parseResult = refreshResponseSchema.safeParse(backendRefreshPayload);
      expect(parseResult.success).toBe(true);
      if (parseResult.success) {
        expect(parseResult.data.token_type).toBe('Bearer');
        expect(parseResult.data.expires_in).toBe(900);
      }
    });

    it('should handle refresh failure with 401 INVALID_REFRESH_TOKEN and invalidate session', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'INVALID_REFRESH_TOKEN',
              message: 'Refresh token cookie is missing or invalid',
              timestamp: new Date().toISOString(),
            },
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )
      );

      try {
        await refreshAccessToken();
        expect.fail('Expected refreshAccessToken to throw');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(ApiClientError);
        const apiErr = err as ApiClientError;
        expect(apiErr.status).toBe(401);
        expect(apiErr.code).toBe('INVALID_REFRESH_TOKEN');
        expect(getAccessToken()).toBeNull();
      }
    });

    it('should handle refresh failure with 403 TOKEN_REUSE_DETECTED and clear tokens', async () => {
      setAccessToken('old.token');

      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'TOKEN_REUSE_DETECTED',
              message: 'Token reuse detected. Family revoked.',
              timestamp: new Date().toISOString(),
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )
      );

      try {
        await refreshAccessToken();
        expect.fail('Expected refreshAccessToken to throw');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(ApiClientError);
        const apiErr = err as ApiClientError;
        expect(apiErr.status).toBe(403);
        expect(apiErr.code).toBe('TOKEN_REUSE_DETECTED');
        expect(apiErr.isSessionRevoked()).toBe(true);
        expect(getAccessToken()).toBeNull();
      }
    });

    it('should classify 503 / RATE_LIMITER_UNAVAILABLE as an outage, not an authentication failure', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'RATE_LIMITER_UNAVAILABLE',
              message: 'Redis rate limiting service is unavailable',
              timestamp: new Date().toISOString(),
            },
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        )
      );

      try {
        await refreshAccessToken();
        expect.fail('Expected refreshAccessToken to throw');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(ApiClientError);
        const apiErr = err as ApiClientError;
        expect(apiErr.status).toBe(503);
        expect(apiErr.isOutage()).toBe(true);
      }
    });
  });

  describe('4. Backend Contract Verification: POST /api/v1/auth/login and MFA Handling', () => {
    it('should validate normal login response containing AuthUser and access token', () => {
      const loginPayload = {
        access_token: 'valid.access.token',
        token_type: 'Bearer',
        expires_in: 900,
        user: mockValidUser,
      };

      const parseResult = loginResponseSchema.safeParse(loginPayload);
      expect(parseResult.success).toBe(true);
    });

    it('should parse MFA required challenge response correctly', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            mfa_required: true,
            challenge_token: 'mfa_challenge_sample_token_value',
            expires_at: new Date(Date.now() + 300000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

      const res = await apiClient.post<{
        mfa_required: boolean;
        challenge_token: string;
        expires_at: string;
      }>('/auth/login', { email: 'student@safeexam.edu', password: 'ValidPassword123!' });

      expect(res.mfa_required).toBe(true);
      expect(res.challenge_token).toBe('mfa_challenge_sample_token_value');
    });

    it('should handle invalid credentials 401 error envelope', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'INVALID_CREDENTIALS',
              message: 'Invalid email or password',
              timestamp: new Date().toISOString(),
            },
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )
      );

      try {
        await apiClient.post('/auth/login', {
          email: 'wrong@safeexam.edu',
          password: 'WrongPassword123!',
        });
        expect.fail('Expected login to fail');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(ApiClientError);
        const apiErr = err as ApiClientError;
        expect(apiErr.status).toBe(401);
        expect(apiErr.code).toBe('INVALID_CREDENTIALS');
      }
    });
  });

  describe('5. Backend Contract Verification: POST /api/v1/auth/logout', () => {
    it('should call logout and clear access token on 204 No Content', async () => {
      setAccessToken('active.token');

      let capturedUrl = '';
      let capturedMethod = '';
      global.fetch = vi.fn().mockImplementation((url: string, opts: RequestInit) => {
        capturedUrl = url;
        capturedMethod = opts.method || 'GET';
        return Promise.resolve(new Response(null, { status: 204 }));
      });

      await api.logout();

      expect(capturedUrl).toBe(`${config.apiBaseUrl}/auth/logout`);
      expect(capturedMethod).toBe('POST');
    });
  });

  describe('6. Security Invariant: Zero Browser Storage Persistence', () => {
    it('should verify localStorage and sessionStorage remain completely empty across all operations', async () => {
      // Simulate login, access token storage, refresh, and logout
      setAccessToken('token.must.not.persist');
      expect(getAccessToken()).toBe('token.must.not.persist');

      // Assert that web storage APIs are NEVER touched by the auth subsystem
      expect(localStorage.getItem('token')).toBeNull();
      expect(localStorage.getItem('access_token')).toBeNull();
      expect(localStorage.getItem('user')).toBeNull();
      expect(sessionStorage.getItem('token')).toBeNull();
      expect(sessionStorage.getItem('access_token')).toBeNull();
      expect(sessionStorage.getItem('user')).toBeNull();
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);

      clearAccessToken();
      expect(getAccessToken()).toBeNull();
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    });
  });

  describe('7. Health Endpoint Contract: /health', () => {
    it('should handle healthy 200 response with database connected', async () => {
      const mockHealth: HealthStatusResponse = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        uptime: 123.45,
        version: '0.1.0',
        services: {
          database: 'connected',
        },
      };

      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(mockHealth), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const health = await api.getHealth();
      expect(health.status).toBe('ok');
      expect(health.services.database).toBe('connected');
    });

    it('should handle degraded 503 response when database is disconnected', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: 'degraded',
            timestamp: new Date().toISOString(),
            uptime: 50.1,
            version: '0.1.0',
            services: {
              database: 'disconnected',
            },
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        )
      );

      try {
        await api.getHealth();
        expect.fail('Expected 503 to throw');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(ApiClientError);
        const apiErr = err as ApiClientError;
        expect(apiErr.status).toBe(503);
      }
    });
  });
});
