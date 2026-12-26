import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { LoginPage } from '../src/pages/public/LoginPage.js';
import { AuthProvider } from '../src/features/auth/AuthProvider.js';
import { useAuth } from '../src/features/auth/useAuth.js';
import { api, ApiClientError } from '../src/services/api.js';
import { apiClient } from '../src/lib/apiClient.js';
import { Role } from '@safe-exam/shared';

const DummyApp: React.FC = () => {
  const { status, user } = useAuth();
  return (
    <div>
      <div data-testid="dashboard-status">{status}</div>
      <div data-testid="dashboard-user">{user?.email}</div>
    </div>
  );
};

const DummyMfaVerify: React.FC = () => {
  const { mfaChallenge } = useAuth();
  return (
    <div>
      <div data-testid="mfa-verify-page">MFA Verification View</div>
      <div data-testid="mfa-challenge-present">{String(Boolean(mfaChallenge?.challengeToken))}</div>
      <div data-testid="mfa-challenge-email">{mfaChallenge?.email || 'none'}</div>
    </div>
  );
};

describe('User Login Page (/login)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  const renderComponent = (initialEntries = ['/login']) => {
    return render(
      <MemoryRouter initialEntries={initialEntries}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/app" element={<DummyApp />} />
            <Route path="/mfa/verify" element={<DummyMfaVerify />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    );
  };

  it('should render login form with email, password, toggle, and register link', () => {
    renderComponent();

    expect(screen.getByRole('heading', { name: /sign in to safeexam/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/^email address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show password/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /register here/i })).toHaveAttribute(
      'href',
      '/register'
    );
  });

  it('should validate email and password presence before submitting', async () => {
    const apiSpy = vi.spyOn(api, 'login');
    renderComponent();

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByText('Email address is required')).toBeInTheDocument();
      expect(screen.getByText('Password is required')).toBeInTheDocument();
    });

    expect(apiSpy).not.toHaveBeenCalled();
  });

  it('should handle standard authenticated login (Outcome A: MFA not required)', async () => {
    vi.spyOn(apiClient, 'refreshAccessToken').mockRejectedValue(
      new ApiClientError({ status: 401, code: 'INVALID_REFRESH_TOKEN', message: 'No cookie' })
    );

    const loginSpy = vi.spyOn(api, 'login').mockResolvedValue({
      access_token: 'valid.access.jwt.token',
      token_type: 'Bearer',
      expires_in: 900,
      user: {
        id: '11111111-2222-3333-4444-555555555555',
        email: 'student.login@safeexam.edu',
        first_name: 'Alex',
        last_name: 'Vance',
        roles: [Role.STUDENT],
        recording_exempt: false,
        is_active: true,
        created_at: new Date().toISOString(),
      },
    });

    renderComponent();

    fireEvent.change(screen.getByLabelText(/^email address/i), {
      target: { value: 'student.login@safeexam.edu' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'SecretPassword123!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('dashboard-status')).toHaveTextContent('authenticated');
      expect(screen.getByTestId('dashboard-user')).toHaveTextContent('student.login@safeexam.edu');
    });

    expect(loginSpy).toHaveBeenCalledWith({
      email: 'student.login@safeexam.edu',
      password: 'SecretPassword123!',
    });

    // Verify zero storage
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('should handle MFA-required login (Outcome B: Challenge issued)', async () => {
    vi.spyOn(apiClient, 'refreshAccessToken').mockRejectedValue(
      new ApiClientError({ status: 401, code: 'INVALID_REFRESH_TOKEN', message: 'No cookie' })
    );

    vi.spyOn(api, 'login').mockResolvedValue({
      mfa_required: true,
      challenge_token: 'mfa.challenge.token.12345',
      expires_at: new Date(Date.now() + 300000).toISOString(),
    });

    renderComponent();

    fireEvent.change(screen.getByLabelText(/^email address/i), {
      target: { value: 'mfa.user@safeexam.edu' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'SecretPassword123!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('mfa-verify-page')).toBeInTheDocument();
      expect(screen.getByTestId('mfa-challenge-present')).toHaveTextContent('true');
      expect(screen.getByTestId('mfa-challenge-email')).toHaveTextContent('mfa.user@safeexam.edu');
    });

    // Assert that challenge token was NOT written to localStorage or sessionStorage
    expect(localStorage.getItem('challenge_token')).toBeNull();
    expect(sessionStorage.getItem('challenge_token')).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('should display error message on invalid credentials (401)', async () => {
    vi.spyOn(api, 'login').mockRejectedValue(
      new ApiClientError({
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      })
    );

    renderComponent();

    fireEvent.change(screen.getByLabelText(/^email address/i), {
      target: { value: 'wrong@safeexam.edu' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'WrongPass123!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByText('Invalid email or password.')).toBeInTheDocument();
    });
  });

  it('should display error message on rate limit (429)', async () => {
    vi.spyOn(api, 'login').mockRejectedValue(
      new ApiClientError({
        status: 429,
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many login attempts',
      })
    );

    renderComponent();

    fireEvent.change(screen.getByLabelText(/^email address/i), {
      target: { value: 'rate@safeexam.edu' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'RatePass123!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(
        screen.getByText(
          'Too many failed login attempts. Please wait a minute before trying again.'
        )
      ).toBeInTheDocument();
    });
  });

  it('should toggle password visibility on show/hide button click', () => {
    renderComponent();

    const pwdInput = screen.getByLabelText(/^password/i) as HTMLInputElement;
    const toggleBtn = screen.getByRole('button', { name: /show password/i });

    expect(pwdInput.type).toBe('password');
    fireEvent.click(toggleBtn);
    expect(pwdInput.type).toBe('text');
    fireEvent.click(toggleBtn);
    expect(pwdInput.type).toBe('password');
  });
});
