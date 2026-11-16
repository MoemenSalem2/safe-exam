/**
 * Standard Successful API Response Envelope
 */
export interface ApiResponse<T = unknown> {
  data: T;
  meta?: Record<string, unknown>;
}

/**
 * Standard API Error Detail Structure
 */
export interface ApiErrorDetails {
  code: string;
  message: string;
  details?: Record<string, unknown> | null;
  timestamp: string;
}

/**
 * Standard API Error Response Envelope
 */
export interface ApiErrorResponse {
  error: ApiErrorDetails;
}

/**
 * System Health Service Status
 */
export type HealthServiceStatus = 'connected' | 'disconnected' | 'degraded';

/**
 * Health Check API Response
 */
export interface HealthStatusResponse {
  status: 'ok' | 'degraded' | 'down';
  timestamp: string;
  uptime: number;
  version: string;
  services: {
    database: HealthServiceStatus;
    redis?: HealthServiceStatus;
  };
}
