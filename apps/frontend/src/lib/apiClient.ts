import { RefreshResponse } from '@safe-exam/shared';
import { config } from './config.js';
import { ApiClientError, parseApiError, createNetworkError } from './errors.js';

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  params?: Record<string, string | number | boolean | undefined | null>;
  skipAuth?: boolean;
  _isRetry?: boolean;
}

// In-memory token storage (never written to localStorage/sessionStorage)
let inMemoryAccessToken: string | null = null;

// Single-flight refresh token promise
let singleFlightRefreshPromise: Promise<string> | null = null;

// Event listeners for session lifecycle
type VoidCallback = () => void;
type TokenCallback = (token: string) => void;

const sessionInvalidatedListeners = new Set<VoidCallback>();
const sessionUnavailableListeners = new Set<VoidCallback>();
const tokenRefreshedListeners = new Set<TokenCallback>();

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function clearAccessToken(): void {
  inMemoryAccessToken = null;
}

export function onSessionInvalidated(callback: VoidCallback): () => void {
  sessionInvalidatedListeners.add(callback);
  return () => sessionInvalidatedListeners.delete(callback);
}

export function onSessionUnavailable(callback: VoidCallback): () => void {
  sessionUnavailableListeners.add(callback);
  return () => sessionUnavailableListeners.delete(callback);
}

export function onTokenRefreshed(callback: TokenCallback): () => void {
  tokenRefreshedListeners.add(callback);
  return () => tokenRefreshedListeners.delete(callback);
}

function notifySessionInvalidated(): void {
  clearAccessToken();
  for (const listener of sessionInvalidatedListeners) {
    try {
      listener();
    } catch {
      // Isolate failing subscribers so remaining listeners still run
    }
  }
}

function notifySessionUnavailable(): void {
  for (const listener of sessionUnavailableListeners) {
    try {
      listener();
    } catch {
      // Isolate failing subscribers so remaining listeners still run
    }
  }
}

function notifyTokenRefreshed(newToken: string): void {
  for (const listener of tokenRefreshedListeners) {
    try {
      listener(newToken);
    } catch {
      // Isolate failing subscribers so remaining listeners still run
    }
  }
}

/**
 * Endpoints that must never trigger access token refresh logic.
 */
const NON_REFRESHABLE_PATHS = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/auth/mfa/verify',
  '/auth/mfa/recover',
];

function isNonRefreshablePath(path: string): boolean {
  return NON_REFRESHABLE_PATHS.some(nonRef => path.includes(nonRef));
}

/**
 * Executes a single-flight token refresh request against the backend.
 * Uses the browser-managed HttpOnly refresh cookie (`credentials: 'include'`).
 */
export async function refreshAccessToken(): Promise<string> {
  // If a refresh is already in-flight, return the existing promise
  if (singleFlightRefreshPromise) {
    return singleFlightRefreshPromise;
  }

  singleFlightRefreshPromise = (async () => {
    try {
      const url = `${config.apiBaseUrl}/auth/refresh`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        credentials: 'include',
      });

      if (!res.ok) {
        const error = await parseApiError(res);
        if (error.isSessionRevoked() || error.status === 401 || error.status === 403) {
          notifySessionInvalidated();
        } else if (error.isOutage()) {
          notifySessionUnavailable();
        }
        throw error;
      }

      const data = (await res.json()) as RefreshResponse;
      if (!data || !data.access_token) {
        throw new ApiClientError({
          status: 500,
          code: 'MALFORMED_REFRESH_RESPONSE',
          message: 'The server returned an invalid refresh token response.',
        });
      }

      setAccessToken(data.access_token);
      notifyTokenRefreshed(data.access_token);
      return data.access_token;
    } catch (err) {
      if (err instanceof ApiClientError) {
        throw err;
      }
      const netErr = createNetworkError(err);
      notifySessionUnavailable();
      throw netErr;
    }
  })().finally(() => {
    singleFlightRefreshPromise = null;
  });

  return singleFlightRefreshPromise;
}

/**
 * Core HTTP Request Execution
 */
export async function request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    params,
    body,
    headers: customHeaders = {},
    skipAuth = false,
    _isRetry = false,
    signal,
    ...restOptions
  } = options;

  let fullUrl = path.startsWith('http')
    ? path
    : `${config.apiBaseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  if (params) {
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        searchParams.append(key, String(value));
      }
    }
    const queryString = searchParams.toString();
    if (queryString) {
      fullUrl += (fullUrl.includes('?') ? '&' : '?') + queryString;
    }
  }

  const headers = new Headers(customHeaders);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  // Attach Authorization header if access token exists and not skipped
  if (!skipAuth && inMemoryAccessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }

  let serializedBody: BodyInit | undefined;
  if (body !== undefined && body !== null) {
    if (
      typeof body === 'string' ||
      body instanceof FormData ||
      body instanceof Blob ||
      body instanceof ArrayBuffer ||
      body instanceof URLSearchParams
    ) {
      serializedBody = body as BodyInit;
    } else {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      serializedBody = JSON.stringify(body);
    }
  }

  let res: Response;
  try {
    res = await fetch(fullUrl, {
      ...restOptions,
      headers,
      body: serializedBody,
      credentials: 'include', // Always send and accept browser-managed HttpOnly auth cookies
      signal,
    });
  } catch (err) {
    throw createNetworkError(err);
  }

  // Handle token expiration & automatic single retry
  if (res.status === 401 && !_isRetry && !isNonRefreshablePath(path)) {
    const errorCandidate = await parseApiError(res.clone());
    if (errorCandidate.isTokenExpired()) {
      const newAccessToken = await refreshAccessToken();
      // Retry the original request with the fresh access token
      return await request<T>(path, {
        ...options,
        _isRetry: true,
        headers: {
          ...customHeaders,
          Authorization: `Bearer ${newAccessToken}`,
        },
      });
    }
  }

  if (!res.ok) {
    throw await parseApiError(res);
  }

  // Handle empty responses (204 No Content, Content-Length: 0)
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as unknown as T;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }

  return (await res.text()) as unknown as T;
}

export const apiClient = {
  get: <T = unknown>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'GET' }),
  post: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'POST', body }),
  put: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'PUT', body }),
  patch: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'PATCH', body }),
  delete: <T = unknown>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'DELETE' }),
  request,
  getAccessToken,
  setAccessToken,
  clearAccessToken,
  refreshAccessToken,
  onSessionInvalidated,
  onSessionUnavailable,
  onTokenRefreshed,
};
