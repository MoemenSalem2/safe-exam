import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AdminUserDetail, Role } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { useAuth } from '../../features/auth/useAuth.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';

const ALL_ROLES: Role[] = [
  Role.STUDENT,
  Role.INSTRUCTOR,
  Role.ADMINISTRATOR,
  Role.INTEGRITY_OFFICER,
];

export const AdminUserDetailPage: React.FC = () => {
  const { userId } = useParams<{ userId: string }>();
  const navigate = useNavigate();
  const { user: currentAdmin } = useAuth();

  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [selectedRoles, setSelectedRoles] = useState<Role[]>([]);
  const [roleReason, setRoleReason] = useState('');
  const [statusActive, setStatusActive] = useState(true);
  const [recordingExempt, setRecordingExempt] = useState(false);
  const [statusReason, setStatusReason] = useState('');

  const [showStatusConfirm, setShowStatusConfirm] = useState(false);
  const [showRoleConfirm, setShowRoleConfirm] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingStatus, setIsSavingStatus] = useState(false);
  const [isSavingRoles, setIsSavingRoles] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadUser = useCallback(async () => {
    if (!userId) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.getAdminUserDetail(userId);
      setDetail(res);
      setSelectedRoles(res.roles);
      setStatusActive(res.is_active);
      setRecordingExempt(res.recording_exempt);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load user details.');
    } finally {
      setIsLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void loadUser();
  }, [loadUser]);

  const handleRoleToggle = (role: Role) => {
    setSelectedRoles(prev =>
      prev.includes(role) ? prev.filter(r => r !== role) : [...prev, role]
    );
  };

  const handleConfirmStatusUpdate = async () => {
    if (!userId || isSavingStatus) return;
    setIsSavingStatus(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const updated = await api.updateAdminUserStatus(userId, {
        is_active: statusActive,
        recording_exempt: recordingExempt,
        reason: statusReason.trim(),
      });
      setDetail(updated);
      setStatusReason('');
      setShowStatusConfirm(false);
      setSuccessMessage(
        'Account status and accommodation settings updated and logged in audit_logs.'
      );
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to update user account status.'
      );
      setShowStatusConfirm(false);
    } finally {
      setIsSavingStatus(false);
    }
  };

  const handleConfirmRolesUpdate = async () => {
    if (!userId || isSavingRoles) return;
    setIsSavingRoles(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const updated = await api.updateAdminUserRoles(userId, {
        roles: selectedRoles,
        reason: roleReason.trim(),
      });
      setDetail(updated);
      setRoleReason('');
      setShowRoleConfirm(false);
      setSuccessMessage(
        'User roles updated via security-definer procedures and recorded in audit_logs.'
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to update user roles.');
      setShowRoleConfirm(false);
    } finally {
      setIsSavingRoles(false);
    }
  };

  if (isLoading) {
    return <LoadingSpinner label="Loading user profile and security history..." fullScreen />;
  }

  if (!detail) {
    return (
      <div style={{ maxWidth: '800px', margin: '2rem auto' }}>
        <Alert variant="danger" title="User Account Unavailable">
          {error || 'User account could not be loaded.'}
        </Alert>
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Button variant="outline" onClick={() => navigate('/admin/users')}>
            &larr; Back to User Directory
          </Button>
        </div>
      </div>
    );
  }

  const isSelf = currentAdmin?.id === detail.id;

  return (
    <div className="admin-user-detail-page">
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to="/admin/users"
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to User Directory
            </Link>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 'var(--space-3)',
            }}
          >
            <h1 className="page-title">
              {detail.first_name} {detail.last_name}
            </h1>
            <Badge variant={detail.is_active ? 'success' : 'danger'}>
              {detail.is_active ? 'ACTIVE' : 'SUSPENDED'}
            </Badge>
          </div>
          <p className="page-subtitle">
            {detail.email} &bull; Registered {new Date(detail.created_at).toLocaleString()}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadUser}>
          Refresh Profile
        </Button>
      </div>

      {successMessage && (
        <Alert
          variant="success"
          title="Account Updated"
          dismissible
          onDismiss={() => setSuccessMessage(null)}
        >
          {successMessage}
        </Alert>
      )}

      {error && (
        <Alert
          variant="danger"
          title="Operation Error"
          dismissible
          onDismiss={() => setError(null)}
        >
          {error}
        </Alert>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Card title="Assigned Exams">
          <div style={{ fontSize: '1.65rem', fontWeight: 800 }}>
            {detail.stats.assigned_exams_count}
          </div>
        </Card>
        <Card title="Exam Attempts">
          <div style={{ fontSize: '1.65rem', fontWeight: 800 }}>{detail.stats.attempts_count}</div>
        </Card>
        <Card title="Authored Exams">
          <div style={{ fontSize: '1.65rem', fontWeight: 800 }}>
            {detail.stats.authored_exams_count}
          </div>
        </Card>
        <Card title="Active Refresh Sessions">
          <div style={{ fontSize: '1.65rem', fontWeight: 800 }}>
            {detail.stats.active_sessions_count}
          </div>
        </Card>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(360px, 100%), 1fr))',
          gap: 'var(--space-6)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Card
          title="Account Lifecycle &amp; Accommodations"
          subtitle="Suspending an account increments token_version and immediately revokes active sessions."
        >
          <div className="input-group">
            <label htmlFor="user-status-select" className="input-label">
              Account Status
            </label>
            <select
              id="user-status-select"
              className="input-field"
              value={statusActive ? 'ACTIVE' : 'SUSPENDED'}
              disabled={isSelf}
              onChange={e => setStatusActive(e.target.value === 'ACTIVE')}
            >
              <option value="ACTIVE">ACTIVE (Permitted to Sign In)</option>
              <option value="SUSPENDED">SUSPENDED (Access Revoked)</option>
            </select>
            {isSelf && (
              <span className="form-helper">
                Administrators cannot suspend their own active account.
              </span>
            )}
          </div>

          <div className="input-group">
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-2)',
                cursor: 'pointer',
              }}
            >
              <input
                id="user-recording-exempt"
                type="checkbox"
                checked={recordingExempt}
                onChange={e => setRecordingExempt(e.target.checked)}
                style={{ width: '18px', height: '18px' }}
              />
              <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
                Grant Camera &amp; Microphone Recording Exemption (recording_exempt)
              </span>
            </label>
            <span className="form-helper">
              Functional accommodation flag only. Never enter medical diagnoses or health records.
            </span>
          </div>

          <div className="input-group">
            <label htmlFor="status-audit-reason" className="input-label">
              Administrative Justification (Audited) *
            </label>
            <textarea
              id="status-audit-reason"
              rows={2}
              className="input-field"
              placeholder="Document the administrative reason for this status or accommodation update..."
              value={statusReason}
              onChange={e => setStatusReason(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button
              variant={statusActive ? 'primary' : 'danger'}
              onClick={() => {
                if (statusReason.trim().length < 3) {
                  setError(
                    'Please enter at least 3 characters of justification for the status update.'
                  );
                  return;
                }
                setShowStatusConfirm(true);
              }}
            >
              Review &amp; Apply Status Update
            </Button>
          </div>
        </Card>

        <Card
          title="Role Assignment Management"
          subtitle="Executes controlled PostgreSQL security-definer role assignment functions."
        >
          <div className="input-group">
            <span className="input-label">Assigned Platform Roles *</span>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-2)',
                marginTop: 'var(--space-2)',
              }}
            >
              {ALL_ROLES.map(r => {
                const checked = selectedRoles.includes(r);
                const disableSelfAdminDemote = isSelf && r === Role.ADMINISTRATOR && checked;
                return (
                  <label
                    key={r}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--space-2)',
                      padding: 'var(--space-2) var(--space-3)',
                      border: '1px solid var(--color-border)',
                      borderRadius: 'var(--radius-md)',
                      backgroundColor: checked ? 'var(--color-primary-light)' : 'var(--color-bg)',
                      cursor: disableSelfAdminDemote ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disableSelfAdminDemote}
                      onChange={() => handleRoleToggle(r)}
                      aria-label={`Role ${r}`}
                      style={{ width: '18px', height: '18px' }}
                    />
                    <span style={{ fontWeight: 600, fontSize: 'var(--font-size-sm)' }}>{r}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="input-group">
            <label htmlFor="role-audit-reason" className="input-label">
              Role Change Justification (Audited) *
            </label>
            <textarea
              id="role-audit-reason"
              rows={2}
              className="input-field"
              placeholder="Document institutional authorization for granting or revoking roles..."
              value={roleReason}
              onChange={e => setRoleReason(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button
              variant="primary"
              onClick={() => {
                if (selectedRoles.length === 0) {
                  setError('At least one role must remain assigned to the user account.');
                  return;
                }
                if (roleReason.trim().length < 3) {
                  setError(
                    'Please enter at least 3 characters of justification for the role update.'
                  );
                  return;
                }
                setShowRoleConfirm(true);
              }}
            >
              Review &amp; Apply Role Changes
            </Button>
          </div>
        </Card>
      </div>

      <Card
        title={`User Audit History (${detail.recent_audit_events.length})`}
        subtitle="Chronological immutable audit events where this user was the actor or target"
      >
        {detail.recent_audit_events.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
            No audit events recorded for this user account.
          </p>
        ) : (
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Actor</th>
                  <th>Target</th>
                  <th>Action</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {detail.recent_audit_events.map(ev => (
                  <tr key={ev.id}>
                    <td style={{ fontSize: 'var(--font-size-xs)', whiteSpace: 'nowrap' }}>
                      {new Date(ev.created_at).toLocaleString()}
                    </td>
                    <td>{ev.actor_email || ev.actor_id}</td>
                    <td>
                      <Badge variant="neutral">{ev.target_type}</Badge>
                    </td>
                    <td>
                      <Badge variant="primary">{ev.action}</Badge>
                    </td>
                    <td style={{ fontSize: 'var(--font-size-xs)' }}>
                      {JSON.stringify(ev.diff_payload)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        isOpen={showStatusConfirm}
        onClose={() => {
          if (!isSavingStatus) setShowStatusConfirm(false);
        }}
        title="Confirm Account Lifecycle Update"
        closeOnBackdrop={!isSavingStatus}
        footer={
          <>
            <Button
              variant="outline"
              disabled={isSavingStatus}
              onClick={() => setShowStatusConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              variant={statusActive ? 'primary' : 'danger'}
              isLoading={isSavingStatus}
              onClick={handleConfirmStatusUpdate}
            >
              Confirm Status Update
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>
          You are updating <strong>{detail.email}</strong> to status{' '}
          <strong>{statusActive ? 'ACTIVE' : 'SUSPENDED'}</strong> (Recording Exempt:{' '}
          <strong>{recordingExempt ? 'Yes' : 'No'}</strong>).
        </p>
        <p
          style={{
            fontSize: 'var(--font-size-xs)',
            color: 'var(--color-text-muted)',
            marginTop: 'var(--space-2)',
          }}
        >
          Reason: {statusReason}
        </p>
      </Modal>

      <Modal
        isOpen={showRoleConfirm}
        onClose={() => {
          if (!isSavingRoles) setShowRoleConfirm(false);
        }}
        title="Confirm Role Assignment Update"
        closeOnBackdrop={!isSavingRoles}
        footer={
          <>
            <Button
              variant="outline"
              disabled={isSavingRoles}
              onClick={() => setShowRoleConfirm(false)}
            >
              Cancel
            </Button>
            <Button variant="primary" isLoading={isSavingRoles} onClick={handleConfirmRolesUpdate}>
              Confirm Role Update
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>
          Assigning roles <strong>{selectedRoles.join(', ')}</strong> to{' '}
          <strong>{detail.email}</strong>. This operation invalidates active tokens and writes an
          immutable record to <code>audit_logs</code>.
        </p>
        <p
          style={{
            fontSize: 'var(--font-size-xs)',
            color: 'var(--color-text-muted)',
            marginTop: 'var(--space-2)',
          }}
        >
          Reason: {roleReason}
        </p>
      </Modal>
    </div>
  );
};
