import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  AdminAuditListResponse,
  AuditActionType,
  AuditIntegrityVerificationReport,
  AuditTargetType,
} from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Button } from '../../components/common/Button.js';
import { Input } from '../../components/common/Input.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Badge } from '../../components/common/Badge.js';

export const AdminAuditLogsPage: React.FC = () => {
  const [data, setData] = useState<AdminAuditListResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [targetTypeFilter, setTargetTypeFilter] = useState<AuditTargetType | ''>('');
  const [actionFilter, setActionFilter] = useState<AuditActionType | ''>('');
  const [eventKeyFilter, setEventKeyFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);

  const [integrityResult, setIntegrityResult] = useState<AuditIntegrityVerificationReport | null>(
    null
  );
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [isExportingCsv, setIsExportingCsv] = useState(false);

  const handleExportCsv = async () => {
    if (isExportingCsv) return;
    setIsExportingCsv(true);
    setError(null);
    try {
      await api.exportAuditLogsCsv({
        target_type: targetTypeFilter || undefined,
        action: actionFilter || undefined,
        event_key: eventKeyFilter || undefined,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
      });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to export audit logs CSV.');
    } finally {
      setIsExportingCsv(false);
    }
  };

  const fetchLogs = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await api.getAdminAuditLogs({
        page,
        limit: 20,
        search: searchQuery || undefined,
        target_type: targetTypeFilter || undefined,
        action: actionFilter || undefined,
        event_key: eventKeyFilter || undefined,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
      });
      setData(response);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load audit log records.');
      }
    } finally {
      setIsLoading(false);
    }
  }, [page, searchQuery, targetTypeFilter, actionFilter, eventKeyFilter, startDate, endDate]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  const handleRunVerification = async () => {
    setIsVerifying(true);
    setVerifyError(null);
    try {
      const result = await api.verifyAdminAuditIntegrity();
      setIntegrityResult(result);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setVerifyError(err.message);
      } else {
        setVerifyError('Failed to run audit integrity verification.');
      }
    } finally {
      setIsVerifying(false);
    }
  };

  useEffect(() => {
    void handleRunVerification();
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setSearchQuery(searchInput.trim());
  };

  const handleClearFilters = () => {
    setSearchInput('');
    setSearchQuery('');
    setTargetTypeFilter('');
    setActionFilter('');
    setEventKeyFilter('');
    setStartDate('');
    setEndDate('');
    setPage(1);
  };

  return (
    <div className="admin-audit-logs-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Audit Integrity &amp; Event Explorer</h1>
          <p className="page-subtitle">
            Inspect append-only security and examination audit records and verify database-level
            immutability controls.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void handleRunVerification()}
            isLoading={isVerifying}
          >
            Run Integrity Verification
          </Button>
          <Button
            variant="outline"
            size="sm"
            isLoading={isExportingCsv}
            disabled={isExportingCsv}
            onClick={() => void handleExportCsv()}
          >
            Export CSV
          </Button>
          <Link to="/admin/dashboard" className="btn btn-outline btn-sm">
            Back to Admin Dashboard
          </Link>
        </div>
      </div>

      {verifyError && (
        <Alert variant="danger" title="Integrity Check Failed">
          {verifyError}
        </Alert>
      )}

      {integrityResult && (
        <div style={{ marginBottom: 'var(--space-6)' }}>
          <Card
            title="Append-Only Audit Integrity Status"
            subtitle={`Checked: ${new Date(integrityResult.verified_at).toLocaleString()} (Principal: ${integrityResult.database_principal})`}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                <Badge variant={integrityResult.is_intact ? 'success' : 'danger'}>
                  {integrityResult.is_intact ? 'VERIFIED INTACT' : 'INTEGRITY ALERT'}
                </Badge>
                <span style={{ fontSize: 'var(--font-size-sm)' }}>
                  {integrityResult.triggers_verified.length} immutability{' '}
                  {integrityResult.triggers_verified.length === 1 ? 'trigger' : 'triggers'} and{' '}
                  {integrityResult.privilege_checks.length} table privilege{' '}
                  {integrityResult.privilege_checks.length === 1 ? 'boundary' : 'boundaries'}{' '}
                  verified.
                </span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 'var(--space-3)',
                }}
              >
                <div
                  style={{
                    padding: 'var(--space-3)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <div
                    style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}
                  >
                    Audit Logs Rows
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>
                    {integrityResult.counts.audit_logs}
                  </div>
                </div>
                <div
                  style={{
                    padding: 'var(--space-3)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <div
                    style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}
                  >
                    Grade History Rows
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>
                    {integrityResult.counts.attempt_grade_history}
                  </div>
                </div>
                <div
                  style={{
                    padding: 'var(--space-3)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <div
                    style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}
                  >
                    Playback Audit Rows
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>
                    {integrityResult.counts.video_playback_audits}
                  </div>
                </div>
                <div
                  style={{
                    padding: 'var(--space-3)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <div
                    style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}
                  >
                    Retention Cleanup Rows
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>
                    {integrityResult.counts.recording_cleanup_audits}
                  </div>
                </div>
              </div>

              <div
                style={{
                  padding: 'var(--space-3)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--color-bg)',
                  fontSize: 'var(--font-size-xs)',
                }}
              >
                <div>
                  <strong>Deterministic Ordered Chain Digest (SHA-256):</strong>{' '}
                  <code>{integrityResult.chain_sha256_digest}</code>
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 'var(--space-2)',
                    marginTop: 'var(--space-2)',
                  }}
                >
                  {integrityResult.triggers_verified.map(trig => (
                    <Badge key={trig.trigger_name} variant={trig.enabled ? 'success' : 'danger'}>
                      {trig.table_name}.{trig.trigger_name}: {trig.enabled ? 'LOCKED' : 'MISSING'}
                    </Badge>
                  ))}
                </div>
              </div>
            </div>
          </Card>
        </div>
      )}

      <div style={{ marginBottom: 'var(--space-6)' }}>
        <Card title="Filter Audit Records">
          <form onSubmit={handleSearchSubmit}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 'var(--space-3)',
              }}
            >
              <Input
                label="Search Target, Actor, or Event"
                placeholder="Email, target ID, or event..."
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
              />
              <div className="input-group">
                <label htmlFor="audit-target-type" className="input-label">
                  Target Type
                </label>
                <select
                  id="audit-target-type"
                  className="input-field"
                  value={targetTypeFilter}
                  onChange={e => {
                    setTargetTypeFilter(e.target.value as AuditTargetType | '');
                    setPage(1);
                  }}
                >
                  <option value="">All Target Types</option>
                  <option value="USER">USER</option>
                  <option value="EXAM">EXAM</option>
                  <option value="ATTEMPT">ATTEMPT</option>
                  <option value="QUESTION">QUESTION</option>
                </select>
              </div>
              <div className="input-group">
                <label htmlFor="audit-action-filter" className="input-label">
                  Action
                </label>
                <select
                  id="audit-action-filter"
                  className="input-field"
                  value={actionFilter}
                  onChange={e => {
                    setActionFilter(e.target.value as AuditActionType | '');
                    setPage(1);
                  }}
                >
                  <option value="">All Actions</option>
                  <option value="CREATE">CREATE</option>
                  <option value="UPDATE">UPDATE</option>
                  <option value="DELETE">DELETE</option>
                  <option value="PUBLISH">PUBLISH</option>
                  <option value="OVERRIDE_GRADE">OVERRIDE_GRADE</option>
                </select>
              </div>
              <Input
                label="Event Key"
                placeholder="e.g. USER_ROLES_UPDATED"
                value={eventKeyFilter}
                onChange={e => {
                  setEventKeyFilter(e.target.value);
                  setPage(1);
                }}
              />
              <Input
                label="From Date (UTC)"
                type="date"
                value={startDate}
                onChange={e => {
                  setStartDate(e.target.value);
                  setPage(1);
                }}
              />
              <Input
                label="To Date (UTC)"
                type="date"
                value={endDate}
                onChange={e => {
                  setEndDate(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>
              <Button type="submit" variant="primary" size="sm">
                Apply Filters
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={handleClearFilters}>
                Clear
              </Button>
            </div>
          </form>
        </Card>
      </div>

      {error && (
        <Alert variant="danger" title="Audit Log Error">
          {error}
        </Alert>
      )}

      <Card title="Append-Only Audit Trail">
        {isLoading ? (
          <LoadingSpinner label="Loading audit logs..." />
        ) : !data || data.logs.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
            No audit log records match the current filter criteria.
          </p>
        ) : (
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Actor</th>
                  <th>Event Key</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {data.logs.map(item => (
                  <tr key={item.id}>
                    <td style={{ whiteSpace: 'nowrap', fontSize: 'var(--font-size-xs)' }}>
                      {new Date(item.created_at).toLocaleString()}
                    </td>
                    <td>
                      <Badge
                        variant={
                          item.action === 'DELETE' || item.action === 'OVERRIDE_GRADE'
                            ? 'warning'
                            : item.action === 'PUBLISH'
                              ? 'success'
                              : 'primary'
                        }
                      >
                        {item.action}
                      </Badge>
                    </td>
                    <td>
                      <strong>{item.target_type}</strong>
                      <div
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-muted)',
                        }}
                      >
                        {item.target_id}
                      </div>
                    </td>
                    <td>{item.actor_name || item.actor_email || 'System'}</td>
                    <td>
                      <code>{item.event_key || `${item.target_type}_${item.action}`}</code>
                    </td>
                    <td>
                      <Link to={`/admin/audit-logs/${item.id}`} className="btn btn-outline btn-sm">
                        Inspect
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data && data.pagination.total_pages > 1 && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 'var(--space-2)',
              marginTop: 'var(--space-4)',
            }}
          >
            <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
              Page {data.pagination.page} of {data.pagination.total_pages} ({data.pagination.total}{' '}
              {data.pagination.total === 1 ? 'audit entry' : 'audit entries'})
            </span>
            <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= data.pagination.total_pages}
                onClick={() => setPage(p => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
};
