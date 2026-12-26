import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { Role, AuthUser } from '@safe-exam/shared';
import { AuthProvider } from '../src/features/auth/AuthProvider.js';
import { useAuth } from '../src/features/auth/useAuth.js';
import { clearAccessToken, getAccessToken } from '../src/lib/apiClient.js';

const mockUser: AuthUser = {
  id: '11111111-2222-3333-4444-555555555555',
  email: 'student@safeexam.edu',
  first_name: 'Alice',
  last_name: 'Smith',
  roles: [Role.STUDENT],
  recording_exempt: false,
  is_active: true,
  created_at: new Date().toISOString(),
};

const TestConsumer: React.FC = () => {
  const { status, user, logout, hasRole, error, retryInit } = useAuth();
  return (
    <div>
      <div data-testid="auth-status">{status}</div>
      <div data-testid="auth-user">{user ? user.email : 'null'}</div>
      <div data-testid="has-student-role">{String(hasRole(Role.STUDENT))}</div>
      <div data-testid="has-instructor-role">{String(hasRole(Role.INSTRUCTOR))}</div>
      <div data-testid="auth-error">{error || 'none'}</div>
      <button onClick={() => void logout()}>Logout</button>
      <button onClick={() => void retryInit()}>Retry</button>
    </div>
  );
};

describe('Authentication Provider & State Management', () => {
  beforeEach(() => {
    clearAccessToken();
    window.history.pushState({}, '', '/app');
    vi.restoreAllMocks();
  });

  it('should skip /auth/refresh on public routes on initial mount', async () => {
    window.history.pushState({}, '', '/');
    const fetchSpy = vi.fn();
    global.fetch = fetchSpy;

    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated');
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('should initialize and restore authenticated session on application mount', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/auth/refresh')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: 'fresh.jwt.token',
              token_type: 'Bearer',
              expires_in: 900,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      if (url.includes('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ user: mockUser }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected: ${url}`));
    });

    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    // Initial state before resolution
    expect(screen.getByTestId('auth-status')).toHaveTextContent(/initializing|authenticated/);

    // Wait for resolution
    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');
    });

    expect(screen.getByTestId('auth-user')).toHaveTextContent('student@safeexam.edu');
    expect(screen.getByTestId('has-student-role')).toHaveTextContent('true');
    expect(screen.getByTestId('has-instructor-role')).toHaveTextContent('false');
    expect(getAccessToken()).toBe('fresh.jwt.token');
  });

  it('should set status to unauthenticated when refresh fails with 401 INVALID_REFRESH_TOKEN', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/auth/refresh')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: 'INVALID_REFRESH_TOKEN',
                message: 'Refresh token cookie is missing or malformed',
              },
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.reject(new Error(`Unexpected: ${url}`));
    });

    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated');
    });

    expect(screen.getByTestId('auth-user')).toHaveTextContent('null');
    expect(getAccessToken()).toBeNull();
  });

  it('should set status to unavailable when backend is down or unreachable', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unavailable');
    });

    expect(screen.getByTestId('auth-user')).toHaveTextContent('null');
    expect(screen.getByTestId('auth-error')).not.toHaveTextContent('none');
  });

  it('should handle logout by calling POST /auth/logout and clearing authentication state', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/auth/refresh')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: 'valid.token',
              token_type: 'Bearer',
              expires_in: 900,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      if (url.includes('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ user: mockUser }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/auth/logout')) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.reject(new Error(`Unexpected: ${url}`));
    });

    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');
    });

    // Click logout
    const logoutBtn = screen.getByText('Logout');
    await act(async () => {
      logoutBtn.click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated');
    });
    expect(screen.getByTestId('auth-user')).toHaveTextContent('null');
    expect(getAccessToken()).toBeNull();
  });
});
