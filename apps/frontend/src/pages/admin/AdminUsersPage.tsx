import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AdminUserListResponse, Role } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

function getRoleBadgeVariant(role: Role): 'danger' | 'warning' | 'primary' | 'neutral' {
  if (role === Role.ADMINISTRATOR) return 'danger';
  if (role === Role.INSTRUCTOR) return 'warning';
  if (role === Role.INTEGRITY_OFFICER) return 'neutral';
  return 'primary';
}

export const AdminUsersPage: React.FC = () => {
  const navigate = useNavigate();
  const [data, setData] = useState<AdminUserListResponse | null>(null);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<Role | ''>('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'SUSPENDED' | ''>('');
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.getAdminUsers({
        search: search.trim() || undefined,
        role: roleFilter || undefined,
        status: statusFilter || undefined,
        page,
        limit: 20,
      });
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to load user management directory.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [page, roleFilter, search, statusFilter]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  return (
    <div className="admin-users-page">
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to="/admin/dashboard"
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to Admin Dashboard
            </Link>
          </div>
          <h1 className="page-title">Institutional User Management</h1>
          <p className="page-subtitle">
            Inspect user accounts, manage role assignments via security-definer procedures, and
            control account activation or suspension with audited justifications.
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={loadUsers}>
          Refresh Directory
        </Button>
      </div>

      {error && (
        <Alert variant="danger" title="Error Loading Users">
          {error}
        </Alert>
      )}

      <Card title="User Directory &amp; Role Filters">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
            gap: 'var(--space-4)',
            marginBottom: 'var(--space-4)',
          }}
        >
          <div className="input-group" style={{ marginBottom: 0 }}>
            <label htmlFor="admin-user-search" className="input-label">
              Search Name or Email
            </label>
            <input
              id="admin-user-search"
              type="text"
              className="input-field"
              placeholder="Search by student or staff email..."
              value={search}
              onChange={e => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>

          <div className="input-group" style={{ marginBottom: 0 }}>
            <label htmlFor="admin-user-role-filter" className="input-label">
              Filter by Role
            </label>
            <select
              id="admin-user-role-filter"
              className="input-field"
              value={roleFilter}
              onChange={e => {
                setRoleFilter(e.target.value as Role | '');
                setPage(1);
              }}
            >
              <option value="">All Roles</option>
              <option value={Role.STUDENT}>STUDENT</option>
              <option value={Role.INSTRUCTOR}>INSTRUCTOR</option>
              <option value={Role.ADMINISTRATOR}>ADMINISTRATOR</option>
              <option value={Role.INTEGRITY_OFFICER}>INTEGRITY_OFFICER</option>
            </select>
          </div>

          <div className="input-group" style={{ marginBottom: 0 }}>
            <label htmlFor="admin-user-status-filter" className="input-label">
              Filter by Account Status
            </label>
            <select
              id="admin-user-status-filter"
              className="input-field"
              value={statusFilter}
              onChange={e => {
                setStatusFilter(e.target.value as 'ACTIVE' | 'SUSPENDED' | '');
                setPage(1);
              }}
            >
              <option value="">All Statuses</option>
              <option value="ACTIVE">Active Accounts</option>
              <option value="SUSPENDED">Suspended Accounts</option>
            </select>
          </div>
        </div>

        {isLoading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '3rem 0' }}>
            <LoadingSpinner label="Loading user directory..." />
          </div>
        ) : !data || data.users.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: '2.5rem 1rem',
              color: 'var(--color-text-muted)',
            }}
          >
            No user accounts match the current search and filter criteria.
          </div>
        ) : (
          <>
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Roles</th>
                    <th>Account Status</th>
                    <th>MFA</th>
                    <th>Recording Accommodation</th>
                    <th>Registered</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {data.users.map(u => (
                    <tr key={u.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>
                          {u.first_name} {u.last_name}
                        </div>
                        <div
                          style={{
                            fontSize: 'var(--font-size-xs)',
                            color: 'var(--color-text-muted)',
                          }}
                        >
                          {u.email}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap' }}>
                          {u.roles.map(r => (
                            <Badge key={r} variant={getRoleBadgeVariant(r)}>
                              {r}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td>
                        <Badge variant={u.is_active ? 'success' : 'danger'}>
                          {u.is_active ? 'ACTIVE' : 'SUSPENDED'}
                        </Badge>
                      </td>
                      <td>
                        <Badge variant={u.mfa_enabled ? 'primary' : 'neutral'}>
                          {u.mfa_enabled ? 'MFA Enabled' : 'Standard'}
                        </Badge>
                      </td>
                      <td>
                        <Badge variant={u.recording_exempt ? 'warning' : 'neutral'}>
                          {u.recording_exempt ? 'Recording Exempt' : 'Standard'}
                        </Badge>
                      </td>
                      <td style={{ fontSize: 'var(--font-size-xs)' }}>
                        {new Date(u.created_at).toLocaleDateString()}
                      </td>
                      <td>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => navigate(`/admin/users/${u.id}`)}
                        >
                          Manage Account
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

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
              <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
                Showing {data.users.length} of {data.pagination.total} accounts (Page{' '}
                {data.pagination.page} of {data.pagination.total_pages})
              </span>
              {data.pagination.total_pages > 1 && (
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
              )}
            </div>
          </>
        )}
      </Card>
    </div>
  );
};
