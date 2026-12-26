import React, { useState } from 'react';
import { Card } from '../../components/common/Card.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { useAuth } from '../../features/auth/useAuth.js';

export const UnavailablePage: React.FC = () => {
  const { error, retryInit } = useAuth();
  const [retrying, setRetrying] = useState(false);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await retryInit();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div style={{ maxWidth: '540px', margin: '4rem auto', textAlign: 'center' }}>
      <Card>
        <span className="badge badge-warning" style={{ marginBottom: '1rem', fontSize: '0.85rem' }}>
          Service Unavailable
        </span>
        <h1 style={{ fontSize: '1.75rem', fontWeight: 700, marginBottom: '0.5rem' }}>
          Server Connection Failed
        </h1>
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: '1.5rem' }}>
          SafeExam could not establish a connection with the backend service. This may be due to
          scheduled maintenance or network interruptions.
        </p>

        {error && (
          <Alert variant="danger" title="Connection Diagnostic">
            {error}
          </Alert>
        )}

        <div
          style={{ marginTop: '1.5rem', display: 'flex', gap: '1rem', justifyContent: 'center' }}
        >
          <Button variant="primary" onClick={handleRetry} isLoading={retrying}>
            Retry Connection
          </Button>
          <a href="/health" className="btn btn-secondary">
            View System Health
          </a>
        </div>
      </Card>
    </div>
  );
};
