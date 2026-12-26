import { ApiErrorResponse } from '@safe-exam/shared';

export interface ApiClientErrorOptions {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  timestamp?: string;
  isNetworkError?: boolean;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly timestamp: string;
  public readonly isNetworkError: boolean;

  constructor(options: ApiClientErrorOptions) {
    super(options.message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.timestamp = options.timestamp || new Date().toISOString();
    this.isNetworkError = options.isNetworkError ?? false;

    // Restore prototype chain for instanceof checks
    Object.setPrototypeOf(this, ApiClientError.prototype);
  }

  /**
   * Checks if this error represents an expired access token that should trigger refresh.
   */
  public isTokenExpired(): boolean {
    return this.status === 401 && this.code === 'TOKEN_EXPIRED';
  }

  /**
   * Checks if this error indicates the session has been permanently revoked,
   * requiring clearing authentication state.
   */
  public isSessionRevoked(): boolean {
    return (
      (this.status === 401 &&
        (this.code === 'TOKEN_REVOKED' ||
          this.code === 'ACCOUNT_DEACTIVATED' ||
          this.code === 'INVALID_REFRESH_TOKEN')) ||
      (this.status === 403 && this.code === 'TOKEN_REUSE_DETECTED')
    );
  }

  /**
   * Checks if this error indicates a server or network outage.
   */
  public isOutage(): boolean {
    return (
      this.isNetworkError ||
      this.status === 502 ||
      this.status === 503 ||
      this.status === 504 ||
      this.code === 'RATE_LIMITER_UNAVAILABLE' ||
      this.code === 'SERVICE_UNAVAILABLE' ||
      this.code === 'NETWORK_ERROR'
    );
  }
}

/**
 * Parses a fetch response or thrown network exception into a typed ApiClientError.
 * Ensures internal server errors (500) do not expose sensitive implementation details.
 */
export async function parseApiError(res: Response): Promise<ApiClientError> {
  const status = res.status;
  let code = `HTTP_${status}`;
  let message = `Request failed with status ${status}`;
  let details: unknown = null;
  let timestamp = new Date().toISOString();

  try {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await res.json()) as Partial<ApiErrorResponse>;
      if (data && typeof data === 'object' && 'error' in data && data.error) {
        code = data.error.code || code;
        message = data.error.message || message;
        details = data.error.details ?? null;
        timestamp = data.error.timestamp || timestamp;
      }
    } else {
      const text = await res.text();
      if (text) {
        message = text.slice(0, 300);
      }
    }
  } catch {
    // If parsing response body fails, use fallback HTTP status text
    message = res.statusText || message;
  }

  // Sanitize internal server errors (500) to protect internal infrastructure details
  if (status >= 500 && status < 600 && code !== 'RATE_LIMITER_UNAVAILABLE') {
    if (status === 503) {
      code = code === `HTTP_${status}` ? 'SERVICE_UNAVAILABLE' : code;
      message = 'The SafeExam service is temporarily unavailable. Please try again shortly.';
    } else if (status === 504) {
      code = 'GATEWAY_TIMEOUT';
      message = 'The service timed out while processing your request.';
    } else {
      code = 'INTERNAL_SERVER_ERROR';
      message = 'An unexpected server error occurred. Our team has been alerted.';
    }
  }

  return new ApiClientError({
    status,
    code,
    message,
    details,
    timestamp,
    isNetworkError: false,
  });
}

/**
 * Creates an ApiClientError representing a network or connection failure.
 */
export function createNetworkError(err?: unknown): ApiClientError {
  const msg =
    err instanceof Error && err.name === 'AbortError'
      ? 'The request was aborted.'
      : 'Unable to connect to the SafeExam server. Please check your internet connection.';

  return new ApiClientError({
    status: 0,
    code: err instanceof Error && err.name === 'AbortError' ? 'ABORTED' : 'NETWORK_ERROR',
    message: msg,
    isNetworkError: true,
  });
}
