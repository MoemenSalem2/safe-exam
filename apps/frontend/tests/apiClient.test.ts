import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  apiClient,
  setAccessToken,
  clearAccessToken,
  getAccessToken,
  request,
} from '../src/lib/apiClient.js';
import { ApiClientError } from '../src/lib/errors.js';

describe('Centralized API Client', () => {
  beforeEach(() => {
    clearAccessToken();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearAccessToken();
  });

  it('should use configured API base URL and send credentials: include by default', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    global.fetch = fetchMock;

    await apiClient.get('/test-endpoint');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [callUrl, callOptions] = fetchMock.mock.calls[0];
    expect(callUrl).toContain('/api/v1/test-endpoint');
    expect(callOptions.credentials).toBe('include');
    expect(callOptions.method).toBe('GET');
  });

  it('should attach in-memory Bearer token to requests unless skipAuth is set', async () => {
    setAccessToken('mock.jwt.token');
    expect(getAccessToken()).toBe('mock.jwt.token');

    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: 123 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );
    global.fetch = fetchMock;

    // Normal request: Authorization header present
    await apiClient.get('/protected-resource');
    expect(fetchMock.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer mock.jwt.token');

    // skipAuth request: Authorization header omitted
    await apiClient.get('/public-resource', { skipAuth: true });
    expect(fetchMock.mock.calls[1][1].headers.get('Authorization')).toBeNull();
  });

  it('should serialize JSON bodies and set Content-Type header on POST, PUT, PATCH', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ received: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    global.fetch = fetchMock;

    await apiClient.post('/create', { name: 'Exam A', duration: 60 });

    const [, options] = fetchMock.mock.calls[0];
    expect(options.method).toBe('POST');
    expect(options.headers.get('Content-Type')).toBe('application/json');
    expect(options.body).toBe(JSON.stringify({ name: 'Exam A', duration: 60 }));
  });

  it('should handle 204 No Content and empty responses cleanly without JSON parsing errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 204,
        statusText: 'No Content',
      })
    );
    global.fetch = fetchMock;

    const result = await apiClient.delete('/item/1');
    expect(result).toBeUndefined();
  });

  it('should parse structured backend ApiErrorResponse envelopes into typed ApiClientError', async () => {
    const errorPayload = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid email address provided',
        details: { email: ['Must be valid format'] },
        timestamp: '2026-11-19T05:00:00.000Z',
      },
    };

    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(errorPayload), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    try {
      await apiClient.post('/submit', {});
      expect.fail('Should have thrown ApiClientError');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(400);
      expect(apiErr.code).toBe('VALIDATION_ERROR');
      expect(apiErr.message).toBe('Invalid email address provided');
      expect(apiErr.details).toEqual({ email: ['Must be valid format'] });
      expect(apiErr.isNetworkError).toBe(false);
    }
  });

  it('should sanitize internal server errors (500) to protect server infrastructure', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 'RAW_SQL_FAIL', message: 'column xyz does not exist in table' },
        }),
        {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    );

    try {
      await apiClient.get('/crash');
      expect.fail('Should have thrown');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(500);
      expect(apiErr.message).toBe(
        'An unexpected server error occurred. Our team has been alerted.'
      );
    }
  });

  it('should catch network exceptions and transform them into network ApiClientError', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    try {
      await apiClient.get('/offline');
      expect.fail('Should have thrown');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.isNetworkError).toBe(true);
      expect(apiErr.status).toBe(0);
      expect(apiErr.code).toBe('NETWORK_ERROR');
      expect(apiErr.message).toContain('Unable to connect to the SafeExam server');
    }
  });

  it('should respect AbortSignal and report abort correctly', async () => {
    const controller = new AbortController();
    global.fetch = vi.fn().mockImplementation((_url, opts) => {
      if (opts.signal?.aborted) {
        const abortErr = new Error('The operation was aborted');
        abortErr.name = 'AbortError';
        return Promise.reject(abortErr);
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true })));
    });

    controller.abort();

    try {
      await request('/aborted', { signal: controller.signal });
      expect.fail('Should have thrown');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.code).toBe('ABORTED');
      expect(apiErr.message).toBe('The request was aborted.');
    }
  });
});
