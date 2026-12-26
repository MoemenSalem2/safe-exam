import React from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../../components/common/Card.js';
import { Alert } from '../../components/common/Alert.js';
import { useAuth } from '../../features/auth/useAuth.js';

export const UnauthorizedPage: React.FC = () => {
  const { user } = useAuth();

  return (
    <div style={{ maxWidth: '540px', margin: '4rem auto', textAlign: 'center' }}>
      <Card>
        <span className="badge badge-danger" style={{ marginBottom: '1rem', fontSize: '0.85rem' }}>
          403 Forbidden
        </span>
        <h1 style={{ fontSize: '1.75rem', fontWeight: 700, marginBottom: '0.5rem' }}>
          Access Restricted
        </h1>
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: '1.5rem' }}>
          You do not possess the required role permissions to access this examination resource.
        </p>

        {user && (
          <Alert variant="warning" title="Your Account Roles">
            Your current assigned roles: <strong>{user.roles?.join(', ') || 'None'}</strong>. If you
            believe this is an error, please contact your course instructor or exam administrator.
          </Alert>
        )}

        <div
          style={{ marginTop: '1.5rem', display: 'flex', gap: '1rem', justifyContent: 'center' }}
        >
          <Link to="/app" className="btn btn-primary">
            Return to Dashboard
          </Link>
          <Link to="/" className="btn btn-secondary">
            Public Home
          </Link>
        </div>
      </Card>
    </div>
  );
};
