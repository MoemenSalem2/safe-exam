import React, { useEffect, useState } from 'react';
import { HealthStatusResponse } from '@safe-exam/shared';
import { api } from '../services/api.js';
import { Card } from '../components/common/Card.js';
import { Badge } from '../components/common/Badge.js';
import { Alert } from '../components/common/Alert.js';
import { Button } from '../components/common/Button.js';
import { LoadingSpinner } from '../components/common/LoadingSpinner.js';

export const HealthPage: React.FC = () => {
  const [health, setHealth] = useState<HealthStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchHealth = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getHealth();
      setHealth(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect to backend service.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchHealth();
  }, []);

  return (
    <div style={{ maxWidth: '800px', margin: '0 auto' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1.5rem',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 700 }}>SafeExam Backend Health</h1>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.9rem' }}>
            Live diagnostic probe against the modular monolith API
          </p>
        </div>
        <Button onClick={fetchHealth} isLoading={loading} variant="primary" size="sm">
          Refresh Status
        </Button>
      </div>

      {loading && !health && <LoadingSpinner label="Querying backend /api/v1/health endpoint..." />}

      {error && (
        <Alert variant="danger" title="Connection Diagnostic Failed">
          {error}
        </Alert>
      )}

      {health && (
        <Card title="System Diagnostics" subtitle={`API Version: ${health.version}`}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: '1rem',
              marginBottom: '1.5rem',
            }}
          >
            <div>
              <span
                style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', display: 'block' }}
              >
                OVERALL STATUS
              </span>
              <Badge
                variant={
                  health.status === 'ok'
                    ? 'success'
                    : health.status === 'degraded'
                      ? 'warning'
                      : 'danger'
                }
              >
                {health.status.toUpperCase()}
              </Badge>
            </div>
            <div>
              <span
                style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', display: 'block' }}
              >
                UPTIME
              </span>
              <strong>{health.uptime}s</strong>
            </div>
            <div>
              <span
                style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', display: 'block' }}
              >
                SERVER TIME
              </span>
              <span style={{ fontSize: '0.85rem' }}>
                {new Date(health.timestamp).toLocaleTimeString()}
              </span>
            </div>
          </div>

          <h3 style={{ fontSize: '1rem', fontWeight: 600, marginBottom: '0.75rem' }}>Subsystems</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '0.5rem',
                background: 'var(--color-surface-hover)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <span>PostgreSQL 16 (Runtime Pool)</span>
              <Badge variant={health.services.database === 'connected' ? 'success' : 'danger'}>
                {health.services.database}
              </Badge>
            </div>
            {health.services.redis && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '0.5rem',
                  background: 'var(--color-surface-hover)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <span>Redis 7 (Rate Limiter & Cache)</span>
                <Badge variant={health.services.redis === 'connected' ? 'success' : 'danger'}>
                  {health.services.redis}
                </Badge>
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
};
