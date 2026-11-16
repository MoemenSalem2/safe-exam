import React, { useEffect, useState } from 'react';
import { api } from '../services/api.js';
import { HealthStatusResponse } from '@safe-exam/shared';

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
    fetchHealth();
  }, []);

  return (
    <div className="card">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1.25rem',
        }}
      >
        <h1 style={{ fontSize: '1.5rem' }}>Backend System Health</h1>
        <button className="btn" onClick={fetchHealth} disabled={loading}>
          {loading ? 'Checking...' : 'Refresh Status'}
        </button>
      </div>

      {loading && (
        <p style={{ color: 'var(--text-muted)' }}>Querying backend /api/v1/health endpoint...</p>
      )}

      {error && (
        <div
          style={{
            padding: '1rem',
            background: '#fee2e2',
            color: '#b91c1c',
            borderRadius: '6px',
            marginBottom: '1rem',
          }}
        >
          <strong>Connection Alert:</strong> {error}
        </div>
      )}

      {health && (
        <div>
          <div style={{ marginBottom: '1rem' }}>
            <strong>System Status: </strong>
            <span
              className={`badge ${
                health.status === 'ok'
                  ? 'badge-success'
                  : health.status === 'degraded'
                    ? 'badge-warning'
                    : 'badge-danger'
              }`}
            >
              {health.status}
            </span>
          </div>

          <div style={{ marginBottom: '0.5rem' }}>
            <strong>Uptime:</strong> {health.uptime} seconds
          </div>

          <div style={{ marginBottom: '0.5rem' }}>
            <strong>API Version:</strong> {health.version}
          </div>

          <div style={{ marginBottom: '1.5rem' }}>
            <strong>Timestamp:</strong> {health.timestamp}
          </div>

          <h2 style={{ fontSize: '1.2rem', marginBottom: '0.75rem' }}>Connected Subsystems</h2>
          <ul>
            <li style={{ marginBottom: '0.5rem' }}>
              <strong>PostgreSQL 16: </strong>
              <span
                className={`badge ${
                  health.services.database === 'connected' ? 'badge-success' : 'badge-danger'
                }`}
              >
                {health.services.database}
              </span>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
};
