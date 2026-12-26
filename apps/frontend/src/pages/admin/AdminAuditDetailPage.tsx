import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AuditLogDetail } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Badge } from '../../components/common/Badge.js';

export const AdminAuditDetailPage: React.FC = () => {
  const { auditId } = useParams<{ auditId: string }>();
  const [data, setData] = useState<AuditLogDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const loadDetail = async () => {
      if (!auditId) return;
      setIsLoading(true);
      setError(null);
      try {
        const res = await api.getAdminAuditLogDetail(auditId);
        setData(res);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message);
        } else {
          setError('Failed to load audit log record details.');
        }
      } finally {
        setIsLoading(false);
      }
    };
    void loadDetail();
  }, [auditId]);

  if (isLoading) {
    return <LoadingSpinner label="Loading audit log event..." fullScreen />;
  }

  if (error || !data) {
    return (
      <div style={{ maxWidth: '800px', margin: '2rem auto' }}>
        <Alert variant="danger" title="Audit Record Unavailable">
          {error || 'Audit entry not found.'}
        </Alert>
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Link to="/admin/audit-logs" className="btn btn-outline btn-sm">
            Back to Audit Explorer
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="admin-audit-detail-page">
      <div className="page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <h1 className="page-title">Audit Event Detail</h1>
            <Badge variant="primary">{data.action}</Badge>
          </div>
          <p className="page-subtitle">Audit ID: {data.id}</p>
        </div>
        <Link to="/admin/audit-logs" className="btn btn-outline btn-sm">
          Back to Audit Explorer
        </Link>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(340px, 100%), 1fr))',
          gap: 'var(--space-6)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Card title="Event Metadata">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 'var(--space-1) var(--space-3)',
              }}
            >
              <span style={{ color: 'var(--color-text-muted)' }}>Recorded At (UTC)</span>
              <strong>{new Date(data.created_at).toLocaleString()}</strong>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 'var(--space-1) var(--space-3)',
              }}
            >
              <span style={{ color: 'var(--color-text-muted)' }}>Target Entity Type</span>
              <strong>{data.target_type}</strong>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 'var(--space-1) var(--space-3)',
              }}
            >
              <span style={{ color: 'var(--color-text-muted)' }}>Target Identifier</span>
              <code>{data.target_id}</code>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 'var(--space-1) var(--space-3)',
              }}
            >
              <span style={{ color: 'var(--color-text-muted)' }}>Actor</span>
              <strong>{data.actor_name || data.actor_email || 'System Process'}</strong>
            </div>
            {data.actor_roles.length > 0 && (
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span style={{ color: 'var(--color-text-muted)' }}>Actor Roles</span>
                <div style={{ display: 'flex', gap: 'var(--space-1)' }}>
                  {data.actor_roles.map(r => (
                    <Badge key={r} variant="neutral">
                      {r}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Card>

        <Card title="Structured Event Payload (JSONB)">
          <pre
            style={{
              backgroundColor: '#0f172a',
              color: '#f8fafc',
              padding: 'var(--space-4)',
              borderRadius: 'var(--radius-md)',
              fontSize: 'var(--font-size-xs)',
              overflowX: 'auto',
              maxHeight: '320px',
            }}
          >
            {JSON.stringify(data.diff_payload, null, 2)}
          </pre>
        </Card>
      </div>

      <Card title={`Related Events on Target (${data.target_type}: ${data.target_id})`}>
        {data.related_events.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
            No other audit events recorded for this target entity.
          </p>
        ) : (
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Event Key</th>
                  <th>View</th>
                </tr>
              </thead>
              <tbody>
                {data.related_events.map(rel => (
                  <tr key={rel.id}>
                    <td>{new Date(rel.created_at).toLocaleString()}</td>
                    <td>
                      <Badge variant="neutral">{rel.action}</Badge>
                    </td>
                    <td>{rel.actor_name || rel.actor_email || 'System'}</td>
                    <td>
                      <code>{rel.event_key || rel.action}</code>
                    </td>
                    <td>
                      <Link to={`/admin/audit-logs/${rel.id}`}>Open</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
};
