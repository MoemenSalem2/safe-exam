import { HealthStatusResponse, ApiErrorResponse } from '@safe-exam/shared';

const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';

export class ApiClientError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly details: unknown;

  constructor(status: number, errorData: ApiErrorResponse['error']) {
    super(errorData.message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = errorData.code;
    this.details = errorData.details;
  }
}

export const api = {
  async getHealth(): Promise<HealthStatusResponse> {
    const res = await fetch(`${BASE_URL}/health`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    });

    const data = await res.json();
    if (!res.ok) {
      if ('error' in data) {
        throw new ApiClientError(res.status, data.error);
      }
      throw new Error(`Failed to fetch health status: HTTP ${res.status}`);
    }

    return data as HealthStatusResponse;
  },
};
