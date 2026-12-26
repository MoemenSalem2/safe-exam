import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { SsoConfigResponse } from '@safe-exam/shared';
import { Card } from '../../components/common/Card.js';
import { Input } from '../../components/common/Input.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { useAuth } from '../../features/auth/useAuth.js';
import { api, ApiClientError } from '../../services/api.js';
import { sanitizeInternalRedirectPath } from '../../routes/redirectSanitizer.js';

interface LocationState {
  from?: {
    pathname: string;
  };
}

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { setSession, setMfaChallenge } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [ssoConfig, setSsoConfig] = useState<SsoConfigResponse | null>(null);

  const ssoErrorCode = searchParams.get('sso_error');
  const ssoErrorMessage = (() => {
    if (!ssoErrorCode) return null;
    switch (ssoErrorCode) {
      case 'SSO_DISABLED':
        return 'Institutional single sign-on is currently disabled.';
      case 'INVALID_STATE':
        return 'Your single sign-on session expired or was invalid. Please try again.';
      case 'EMAIL_NOT_VERIFIED':
        return 'Your institutional account email is not verified.';
      case 'DOMAIN_NOT_ALLOWED':
        return 'Your email domain is not authorized for this SafeExam instance.';
      case 'ACCOUNT_NOT_PROVISIONED':
        return 'No SafeExam account is linked to your institutional identity. Contact your administrator.';
      default:
        return 'Institutional single sign-on could not be completed. Please sign in with your password or contact support.';
    }
  })();

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (typeof api.getSsoConfig !== 'function') return;
        const res = await api.getSsoConfig();
        if (active && res && res.enabled) {
          setSsoConfig(res);
        }
      } catch {
        // Leave SSO hidden if configuration probe fails
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const locationState = location.state as LocationState | null;
  const redirectTarget = sanitizeInternalRedirectPath(locationState?.from?.pathname, '/app');

  const validate = (): boolean => {
    const errs: { email?: string; password?: string } = {};
    if (!email.trim()) {
      errs.email = 'Email address is required';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      errs.email = 'Please enter a valid email address';
    }

    if (!password) {
      errs.password = 'Password is required';
    }

    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (!validate()) {
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setFieldErrors({});

    try {
      const result = await api.login({
        email: email.trim().toLowerCase(),
        password,
      });

      if ('mfa_required' in result && result.mfa_required) {
        // Outcome B: MFA challenge issued
        setMfaChallenge({
          challengeToken: result.challenge_token,
          expiresAt: result.expires_at,
          email: email.trim().toLowerCase(),
          redirectTo: redirectTarget,
        });

        // Navigate to MFA verification without leaking challenge in URL or storage
        navigate('/mfa/verify', { replace: true });
        return;
      }

      // Outcome A: Standard login without MFA
      if ('access_token' in result && result.access_token) {
        setSession(result.access_token, result.user);
        navigate(redirectTarget, { replace: true });
      }
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          setError('Invalid email or password.');
        } else if (err.status === 403) {
          setError(
            err.message ||
              'Your account is currently inactive or restricted. Please contact academic administration.'
          );
        } else if (err.status === 429) {
          setError('Too many failed login attempts. Please wait a minute before trying again.');
        } else if (err.isOutage()) {
          setError('Authentication service is temporarily unavailable. Please try again shortly.');
        } else {
          setError(err.message || 'Authentication failed. Please verify your credentials.');
        }
      } else {
        setError('An unexpected connection error occurred during login.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-header">
        <h1>Sign In to SafeExam</h1>
        <p>Access your examinations, course submissions, and proctoring dashboard</p>
      </div>

      <Card>
        {ssoErrorMessage && (
          <Alert variant="warning" title="Single Sign-On Unavailable">
            {ssoErrorMessage}
          </Alert>
        )}

        {error && (
          <Alert variant="danger" title="Sign In Failed">
            {error}
          </Alert>
        )}

        <form onSubmit={handleSubmit} noValidate aria-label="Sign In Form">
          <Input
            label="Email Address"
            type="email"
            placeholder="student@university.edu"
            autoComplete="username"
            value={email}
            onChange={e => {
              setEmail(e.target.value);
              if (fieldErrors.email) setFieldErrors(prev => ({ ...prev, email: undefined }));
            }}
            error={fieldErrors.email}
            disabled={isSubmitting}
            required
          />

          <Input
            label="Password"
            type={showPassword ? 'text' : 'password'}
            placeholder="••••••••••••"
            autoComplete="current-password"
            value={password}
            onChange={e => {
              setPassword(e.target.value);
              if (fieldErrors.password) setFieldErrors(prev => ({ ...prev, password: undefined }));
            }}
            error={fieldErrors.password}
            disabled={isSubmitting}
            required
            rightElement={
              <button
                type="button"
                className="input-suffix-btn"
                onClick={() => setShowPassword(prev => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            }
          />

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '-0.5rem' }}>
            <Link to="/forgot-password" style={{ fontSize: '0.875rem' }}>
              Forgot password?
            </Link>
          </div>

          <Button
            type="submit"
            variant="primary"
            style={{ width: '100%', marginTop: '1rem' }}
            disabled={isSubmitting}
            isLoading={isSubmitting}
          >
            Sign In
          </Button>
        </form>

        {ssoConfig?.enabled && (
          <div
            style={{
              marginTop: '1rem',
              paddingTop: '1rem',
              borderTop: '1px solid var(--color-border)',
            }}
          >
            <a
              href={ssoConfig.login_url || '/api/v1/auth/sso/login'}
              className="btn btn-outline"
              style={{ width: '100%' }}
            >
              Sign in with {ssoConfig.provider_name}
            </a>
          </div>
        )}

        <div style={{ marginTop: '1.5rem', textAlign: 'center', fontSize: '0.875rem' }}>
          <span style={{ color: 'var(--color-text-muted)' }}>Need an account? </span>
          <Link to="/register">Register here</Link>
        </div>
      </Card>
    </div>
  );
};
