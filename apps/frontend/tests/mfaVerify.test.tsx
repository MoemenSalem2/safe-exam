import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { MfaVerifyPage } from '../src/pages/mfa/MfaVerifyPage.js';
import { AuthProvider } from '../src/features/auth/AuthProvider.js';
import { useAuth } from '../src/features/auth/useAuth.js';
import { api, ApiClientError } from '../src/services/api.js';
import { Role } from '@safe-exam/shared';

const ChallengeSetter: React.FC<{
  challengeToken?: string;
  email?: string;
  redirectTo?: string;
  children: React.ReactNode;
}> = ({ challengeToken, email, redirectTo, children }) => {
  const { setMfaChallenge } = useAuth();

  React.useEffect(() => {
    if (challengeToken) {
      setMfaChallenge({
        challengeToken,
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        email: email || 'student@safeexam.edu',
        redirectTo: redirectTo || '/app',
      });
    }
  }, [challengeToken, email, redirectTo, setMfaChallenge]);

  return <>{children}</>;
};

const DummyDashboard: React.FC = () => {
  const { status, user } = useAuth();
  return (
    <div>
      <div data-testid="dashboard-status">{status}</div>
      <div data-testid="dashboard-user">{user?.email}</div>
    </div>
  );
};

describe('MFA Login Verification Page (/mfa/verify)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  const renderComponent = (challengeToken?: string) => {
    return render(
      <MemoryRouter initialEntries={['/mfa/verify']}>
        <AuthProvider>
          <ChallengeSetter challengeToken={challengeToken}>
            <Routes>
              <Route path="/mfa/verify" element={<MfaVerifyPage />} />
              <Route path="/app" element={<DummyDashboard />} />
              <Route path="/login" element={<div>Sign In Screen</div>} />
            </Routes>
          </ChallengeSetter>
        </AuthProvider>
      </MemoryRouter>
    );
  };

  it('should display warning alert when accessed without an active in-memory challenge', () => {
    renderComponent(undefined);

    expect(
      screen.getByText(/no active mfa challenge was found for this session/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /go to sign in/i })).toBeInTheDocument();
  });

  it('should render TOTP input and verify button when challenge is active in memory', async () => {
    renderComponent('valid.test.challenge.token');

    await waitFor(() => {
      expect(screen.getByLabelText(/authenticator code/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^verify code$/i })).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /use a recovery code instead/i })
      ).toBeInTheDocument();
    });
  });

  it('should sanitize input to only allow 6 numeric digits', async () => {
    renderComponent('valid.test.challenge.token');

    await waitFor(() => {
      expect(screen.getByLabelText(/authenticator code/i)).toBeInTheDocument();
    });

    const input = screen.getByLabelText(/authenticator code/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '12abc34xyz56extra' } });

    expect(input.value).toBe('123456');
  });

  it('should successfully verify 6-digit TOTP code and authenticate user', async () => {
    const verifySpy = vi.spyOn(api, 'verifyMfa').mockResolvedValue({
      access_token: 'mfa.authenticated.jwt.token',
      token_type: 'Bearer',
      expires_in: 900,
      user: {
        id: '22222222-3333-4444-5555-666666666666',
        email: 'student@safeexam.edu',
        first_name: 'Gordon',
        last_name: 'Freeman',
        roles: [Role.STUDENT],
        recording_exempt: false,
        is_active: true,
        created_at: new Date().toISOString(),
      },
    });

    renderComponent('valid.challenge.token.123');

    await waitFor(() => {
      expect(screen.getByLabelText(/authenticator code/i)).toBeInTheDocument();
    });

    const input = screen.getByLabelText(/authenticator code/i);
    fireEvent.change(input, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: /^verify code$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('dashboard-status')).toHaveTextContent('authenticated');
      expect(screen.getByTestId('dashboard-user')).toHaveTextContent('student@safeexam.edu');
    });

    expect(verifySpy).toHaveBeenCalledWith({
      challenge_token: 'valid.challenge.token.123',
      totp_code: '654321',
    });

    // Verify zero storage
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('should handle invalid TOTP error (400/401)', async () => {
    vi.spyOn(api, 'verifyMfa').mockRejectedValue(
      new ApiClientError({
        status: 400,
        code: 'INVALID_TOTP_CODE',
        message: 'TOTP code is invalid or already consumed',
      })
    );

    renderComponent('challenge.tok');

    await waitFor(() => {
      expect(screen.getByLabelText(/authenticator code/i)).toBeInTheDocument();
    });

    const input = screen.getByLabelText(/authenticator code/i);
    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: /^verify code$/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/invalid verification code\. check that your device time is accurate/i)
      ).toBeInTheDocument();
    });
  });

  it('should handle expired challenge and clear challenge state', async () => {
    vi.spyOn(api, 'verifyMfa').mockRejectedValue(
      new ApiClientError({
        status: 401,
        code: 'CHALLENGE_EXPIRED',
        message: 'Challenge token has expired',
      })
    );

    renderComponent('challenge.expired.tok');

    await waitFor(() => {
      expect(screen.getByLabelText(/authenticator code/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/authenticator code/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /^verify code$/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/your verification session has expired\. please return to login/i)
      ).toBeInTheDocument();
    });
  });

  it('should switch to recovery code mode, normalize Crockford Base32, and log in', async () => {
    const recoverSpy = vi.spyOn(api, 'recoverMfa').mockResolvedValue({
      access_token: 'recovered.jwt.token',
      token_type: 'Bearer',
      expires_in: 900,
      user: {
        id: '33333333-4444-5555-6666-777777777777',
        email: 'recovered.student@safeexam.edu',
        first_name: 'Alyx',
        last_name: 'Vance',
        roles: [Role.STUDENT],
        recording_exempt: false,
        is_active: true,
        created_at: new Date().toISOString(),
      },
    });

    renderComponent('recovery.challenge.token');

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /use a recovery code instead/i })
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /use a recovery code instead/i }));

    expect(screen.getByLabelText(/^recovery code$/i)).toBeInTheDocument();

    const recoveryInput = screen.getByLabelText(/^recovery code$/i);
    // Enter 16-char Crockford Base32 with lowercase and hyphens
    fireEvent.change(recoveryInput, { target: { value: '2345-6789-abcd-efgh' } });

    fireEvent.click(screen.getByRole('button', { name: /log in with recovery code/i }));

    await waitFor(() => {
      expect(screen.getByTestId('dashboard-status')).toHaveTextContent('authenticated');
      expect(screen.getByTestId('dashboard-user')).toHaveTextContent(
        'recovered.student@safeexam.edu'
      );
    });

    expect(recoverSpy).toHaveBeenCalledWith({
      challenge_token: 'recovery.challenge.token',
      recovery_code: '2345-6789-ABCD-EFGH',
    });

    // Zero storage
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});
