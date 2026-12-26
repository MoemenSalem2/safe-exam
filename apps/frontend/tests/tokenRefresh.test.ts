import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  apiClient,
  setAccessToken,
  clearAccessToken,
  getAccessToken,
  refreshAccessToken,
  onSessionInvalidated,
  onSessionUnavailable,
} from '../src/lib/apiClient.js';
import { ApiClientError } from '../src/lib/errors.js';

function getAuthHeader(opts?: RequestInit): string | null {
  if (!opts || !opts.headers) return null;
  if (opts.headers instanceof Headers) {
    return opts.headers.get('Authorization');
  }
  const rec = opts.headers as Record<string, string>;
  return rec['Authorization'] || rec['authorization'] || null;
}

describe('Secure Access-Token Renewal & Single-Flight Concurrency', () => {
  beforeEach(() => {
    clearAccessToken();
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearAccessToken();
  });

  it('should restore session by calling POST /auth/refresh using browser-managed HttpOnly cookie', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: 'fresh.jwt.token.v1',
          token_type: 'Bearer',
          expires_in: 900,
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    );
    global.fetch = fetchMock;

    const token = await refreshAccessToken();
    expect(token).toBe('fresh.jwt.token.v1');
    expect(getAccessToken()).toBe('fresh.jwt.token.v1');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain('/auth/refresh');
    expect(opts.credentials).toBe('include');
    expect(opts.method).toBe('POST');

    // Verify ZERO token storage in localStorage or sessionStorage
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('should automatically refresh token and retry request when encountering 401 TOKEN_EXPIRED', async () => {
    setAccessToken('stale.jwt.token');

    let callCount = 0;
    const fetchMock = vi.fn().mockImplementation((url: string, opts: RequestInit) => {
      callCount++;
      if (url.includes('/exams/101')) {
        const auth = getAuthHeader(opts);
        if (auth === 'Bearer stale.jwt.token') {
          // First attempt returns 401 TOKEN_EXPIRED
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: {
                  code: 'TOKEN_EXPIRED',
                  message: 'Access token has expired',
                  timestamp: new Date().toISOString(),
                },
              }),
              { status: 401, headers: { 'Content-Type': 'application/json' } }
            )
          );
        }
        if (auth === 'Bearer new.refreshed.jwt') {
          // Retried attempt with fresh token returns 200 OK
          return Promise.resolve(
            new Response(JSON.stringify({ exam_id: 101, title: 'Operating Systems' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
      }

      if (url.includes('/auth/refresh')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: 'new.refreshed.jwt',
              token_type: 'Bearer',
              expires_in: 900,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }

      return Promise.reject(new Error(`Unexpected call: ${url}`));
    });

    global.fetch = fetchMock;

    const data = await apiClient.get<{ exam_id: number; title: string }>('/exams/101');

    expect(data.exam_id).toBe(101);
    expect(data.title).toBe('Operating Systems');
    expect(getAccessToken()).toBe('new.refreshed.jwt');

    // Total calls: 1 initial (401) + 1 refresh (200) + 1 retry (200) = 3 calls
    expect(callCount).toBe(3);
  });

  it('should coalesce concurrent expired requests into a single-flight refresh operation', async () => {
    setAccessToken('expired.multi.jwt');

    let refreshCalls = 0;
    const fetchMock = vi.fn().mockImplementation((url: string, opts: RequestInit) => {
      const auth = getAuthHeader(opts);

      if (url.includes('/auth/refresh')) {
        refreshCalls++;
        // Simulate slight network delay for refresh
        return new Promise(resolve => {
          setTimeout(() => {
            resolve(
              new Response(
                JSON.stringify({
                  access_token: 'coalesced.refreshed.jwt',
                  token_type: 'Bearer',
                  expires_in: 900,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            );
          }, 20);
        });
      }

      if (auth === 'Bearer expired.multi.jwt') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: 'TOKEN_EXPIRED',
                message: 'Access token has expired',
              },
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }

      if (auth === 'Bearer coalesced.refreshed.jwt') {
        return Promise.resolve(
          new Response(JSON.stringify({ url, ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }

      return Promise.reject(new Error(`Unexpected call: ${url}`));
    });

    global.fetch = fetchMock;

    // Fire 3 simultaneous requests with the expired token
    const [res1, res2, res3] = await Promise.all([
      apiClient.get('/resource/A'),
      apiClient.get('/resource/B'),
      apiClient.get('/resource/C'),
    ]);

    expect(res1).toEqual({ url: expect.stringContaining('/resource/A'), ok: true });
    expect(res2).toEqual({ url: expect.stringContaining('/resource/B'), ok: true });
    expect(res3).toEqual({ url: expect.stringContaining('/resource/C'), ok: true });

    // CRITICAL: Exactly ONE refresh network call was executed!
    expect(refreshCalls).toBe(1);
    expect(getAccessToken()).toBe('coalesced.refreshed.jwt');
  });

  it('should enforce a strict single-retry policy and never enter infinite refresh loops', async () => {
    setAccessToken('problematic.token');

    let examCalls = 0;
    let refreshCalls = 0;

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/auth/refresh')) {
        refreshCalls++;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: 'new.token.but.backend.still.rejects',
              token_type: 'Bearer',
              expires_in: 900,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }

      if (url.includes('/strict-endpoint')) {
        examCalls++;
        // Persistent 401 TOKEN_EXPIRED on both initial attempt AND retry
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: 'TOKEN_EXPIRED',
                message: 'Access token has expired',
              },
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }

      return Promise.reject(new Error(`Unexpected call: ${url}`));
    });

    global.fetch = fetchMock;

    try {
      await apiClient.get('/strict-endpoint');
      expect.fail('Should have thrown on repeated 401');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(401);
      expect(apiErr.code).toBe('TOKEN_EXPIRED');

      // Exactly 1 initial request + 1 retry request = 2 exam calls. No loop!
      expect(examCalls).toBe(2);
      expect(refreshCalls).toBe(1);
    }
  });

  it('should not attempt refresh on non-refreshable endpoints (/login, /register, /refresh)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'INVALID_CREDENTIALS',
            message: 'Email or password incorrect',
          },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    );
    global.fetch = fetchMock;

    try {
      await apiClient.post('/auth/login', { email: 'bad@user.com', password: 'bad' });
      expect.fail('Should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      // Verify NO call was made to /auth/refresh
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toContain('/auth/login');
    }
  });

  it('should not attempt refresh for non-expired 401 errors (e.g. UNAUTHORIZED, TOKEN_REVOKED)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'TOKEN_REVOKED',
            message: 'Session has been invalidated due to token version change',
          },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    );
    global.fetch = fetchMock;

    try {
      await apiClient.get('/some-route');
      expect.fail('Should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.code).toBe('TOKEN_REVOKED');
      // No refresh attempt was made because error code was not TOKEN_EXPIRED
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('should notify session invalidation when refresh returns 401 INVALID_REFRESH_TOKEN or 403 TOKEN_REUSE_DETECTED', async () => {
    const invalidationSpy = vi.fn();
    const unsub = onSessionInvalidated(invalidationSpy);

    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'TOKEN_REUSE_DETECTED',
            message: 'Revoked refresh token reuse detected. Family revoked.',
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
    );

    try {
      await refreshAccessToken();
      expect.fail('Should fail');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ApiClientError);
      expect(invalidationSpy).toHaveBeenCalledTimes(1);
      expect(getAccessToken()).toBeNull();
    } finally {
      unsub();
    }
  });

  it('should notify session unavailable when refresh encounters network outage or 503', async () => {
    const unavailableSpy = vi.fn();
    const unsub = onSessionUnavailable(unavailableSpy);

    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    try {
      await refreshAccessToken();
      expect.fail('Should fail');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.isNetworkError).toBe(true);
      expect(unavailableSpy).toHaveBeenCalledTimes(1);
    } finally {
      unsub();
    }
  });
});
