import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Card } from '../../components/common/Card.js';
import { Input } from '../../components/common/Input.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { useAuth } from '../../features/auth/useAuth.js';
import { api, ApiClientError } from '../../services/api.js';
import { sanitizeInternalRedirectPath } from '../../routes/redirectSanitizer.js';

export const MfaVerifyPage: React.FC = () => {
  const navigate = useNavigate();
  const { mfaChallenge, setSession, clearMfaChallenge } = useAuth();

  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);

  // If no active challenge in memory, guide user back to login
  if (!mfaChallenge || !mfaChallenge.challengeToken) {
    return (
      <div className="auth-container">
        <div className="auth-header">
          <h1>MFA Verification</h1>
          <p>Two-factor authentication step-up</p>
        </div>
        <Card title="Session Missing" subtitle="No Active Challenge">
          <Alert variant="warning" title="Sign In Required">
            No active MFA challenge was found for this session. Please sign in with your email and
            password first.
          </Alert>
          <Button
            type="button"
            variant="primary"
            style={{ width: '100%', marginTop: '1.5rem' }}
            onClick={() => navigate('/login', { replace: true })}
          >
            Go to Sign In
          </Button>
        </Card>
      </div>
    );
  }

  const handleTotpChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Only accept numeric digits, up to 6 characters
    const sanitized = e.target.value.replace(/\D/g, '').slice(0, 6);
    setTotpCode(sanitized);
    if (fieldError) setFieldError(undefined);
    if (error) setError(null);
  };

  const handleRecoveryCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Normalize Crockford Base32 characters: uppercase, keep hyphens/alphanumerics
    const raw = e.target.value.toUpperCase();
    setRecoveryCode(raw);
    if (fieldError) setFieldError(undefined);
    if (error) setError(null);
  };

  const handleTotpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (!/^\d{6}$/.test(totpCode)) {
      setFieldError('Please enter a valid 6-digit verification code');
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setFieldError(undefined);

    try {
      const res = await api.verifyMfa({
        challenge_token: mfaChallenge.challengeToken,
        totp_code: totpCode,
      });

      // Update session with access token and user payload
      setSession(res.access_token, res.user);
      navigate(sanitizeInternalRedirectPath(mfaChallenge.redirectTo, '/app'), { replace: true });
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 400 || err.status === 401) {
          if (err.code === 'CHALLENGE_EXPIRED' || err.code === 'CHALLENGE_NOT_FOUND') {
            setError('Your verification session has expired. Please return to login.');
          } else {
            setError(
              'Invalid verification code. Check that your device time is accurate and try again.'
            );
          }
        } else if (err.status === 429) {
          setError('Too many failed verification attempts. Please wait a minute before retrying.');
        } else if (err.isOutage()) {
          setError('Verification service is temporarily unavailable. Please try again shortly.');
        } else {
          setError(err.message || 'MFA verification failed.');
        }
      } else {
        setError('An unexpected connection error occurred during verification.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    // Strip hyphens and whitespace to validate 16 Crockford Base32 characters
    const cleanCode = recoveryCode.replace(/[\s-]/g, '').toUpperCase();
    if (cleanCode.length !== 16) {
      setFieldError('Recovery code must be 16 characters (e.g. ABCD-EFGH-JKMN-PQRT)');
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setFieldError(undefined);

    try {
      const res = await api.recoverMfa({
        challenge_token: mfaChallenge.challengeToken,
        recovery_code: recoveryCode.trim(),
      });

      setSession(res.access_token, res.user);
      navigate(sanitizeInternalRedirectPath(mfaChallenge.redirectTo, '/app'), { replace: true });
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 400 || err.status === 401) {
          if (err.code === 'CHALLENGE_EXPIRED' || err.code === 'CHALLENGE_NOT_FOUND') {
            setError('Your verification session has expired. Please return to login.');
          } else {
            setError('Invalid or previously consumed recovery code. Please check and try again.');
          }
        } else if (err.status === 429) {
          setError('Too many failed recovery attempts. Please wait a minute before retrying.');
        } else if (err.isOutage()) {
          setError('Verification service is temporarily unavailable.');
        } else {
          setError(err.message || 'Recovery code verification failed.');
        }
      } else {
        setError('An unexpected connection error occurred.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-header">
        <h1>Two-Factor Verification</h1>
        <p>
          {mode === 'totp'
            ? 'Enter the 6-digit code from your authenticator app'
            : 'Enter one of your 16-character backup recovery codes'}
        </p>
      </div>

      <Card>
        {error && (
          <Alert variant="danger" title="Verification Failed">
            {error}
          </Alert>
        )}

        {mode === 'totp' ? (
          <form onSubmit={handleTotpSubmit} aria-label="TOTP Verification Form">
            <Input
              label="Authenticator Code"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              placeholder="123456"
              maxLength={6}
              value={totpCode}
              onChange={handleTotpChange}
              error={fieldError}
              helperText="Enter the rotating 6-digit code shown in your authenticator app"
              className="totp-input"
              disabled={isSubmitting}
              autoFocus
              required
            />

            <Button
              type="submit"
              variant="primary"
              style={{ width: '100%', marginTop: '1rem' }}
              disabled={isSubmitting || totpCode.length !== 6}
              isLoading={isSubmitting}
            >
              Verify Code
            </Button>

            <div style={{ marginTop: '1.25rem', textAlign: 'center' }}>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ width: '100%' }}
                onClick={() => {
                  setMode('recovery');
                  setError(null);
                  setFieldError(undefined);
                }}
              >
                Use a Recovery Code instead
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleRecoverySubmit} aria-label="Recovery Code Form">
            <Alert variant="info" title="Single-Use Recovery Code">
              Each recovery code can be used only once. After logging in, you can generate fresh
              codes in your account settings.
            </Alert>

            <Input
              label="Recovery Code"
              type="text"
              placeholder="XXXX-XXXX-XXXX-XXXX"
              value={recoveryCode}
              onChange={handleRecoveryCodeChange}
              error={fieldError}
              helperText="Format: 16 letters/digits (excluding I, L, O, U)"
              disabled={isSubmitting}
              autoFocus
              required
            />

            <Button
              type="submit"
              variant="primary"
              style={{ width: '100%', marginTop: '1rem' }}
              disabled={isSubmitting || !recoveryCode.trim()}
              isLoading={isSubmitting}
            >
              Log In with Recovery Code
            </Button>

            <div style={{ marginTop: '1.25rem', textAlign: 'center' }}>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ width: '100%' }}
                onClick={() => {
                  setMode('totp');
                  setError(null);
                  setFieldError(undefined);
                }}
              >
                Use Authenticator App instead
              </button>
            </div>
          </form>
        )}

        <div style={{ marginTop: '1.5rem', textAlign: 'center', fontSize: '0.875rem' }}>
          <Link
            to="/login"
            onClick={() => {
              clearMfaChallenge();
            }}
          >
            &larr; Back to sign in
          </Link>
        </div>
      </Card>
    </div>
  );
};
