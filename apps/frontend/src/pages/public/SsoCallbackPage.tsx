import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Role } from '@safe-exam/shared';
import { useAuth } from '../../features/auth/useAuth.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Card } from '../../components/common/Card.js';
import { Alert } from '../../components/common/Alert.js';

/**
 * Completes an OIDC/SSO redirect using the browser-managed HttpOnly refresh cookie.
 * Never reads tokens from URL query parameters or hash fragments.
 */
export const SsoCallbackPage: React.FC = () => {
  const { status, user, error } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (status === 'authenticated' && user) {
      if (user.roles?.includes(Role.ADMINISTRATOR)) {
        navigate('/admin/dashboard', { replace: true });
      } else if (user.roles?.includes(Role.INSTRUCTOR)) {
        navigate('/instructor/dashboard', { replace: true });
      } else if (user.roles?.includes(Role.STUDENT)) {
        navigate('/student/dashboard', { replace: true });
      } else {
        navigate('/app', { replace: true });
      }
    }
  }, [status, user, navigate]);

  if (status === 'initializing' || status === 'authenticated') {
    return <LoadingSpinner label="Completing institutional sign-in..." fullScreen />;
  }

  return (
    <div className="auth-container">
      <div className="auth-header">
        <h1>Single Sign-On Incomplete</h1>
        <p>Your session could not be established</p>
      </div>
      <Card>
        <Alert variant="danger" title="Authentication Failed">
          {error || 'No valid SSO session cookie was found. Please try signing in again.'}
        </Alert>
        <Link to="/login" className="btn btn-primary" style={{ width: '100%' }}>
          Return to Sign In
        </Link>
      </Card>
    </div>
  );
};
