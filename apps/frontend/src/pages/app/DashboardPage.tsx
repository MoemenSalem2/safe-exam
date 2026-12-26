import React from 'react';
import { Link } from 'react-router-dom';
import { Role } from '@safe-exam/shared';
import { useAuth } from '../../features/auth/useAuth.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';

export const DashboardPage: React.FC = () => {
  const { user, hasRole } = useAuth();

  return (
    <div className="dashboard-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Welcome, {user?.first_name}</h1>
          <p className="page-subtitle">
            Signed in as {user?.email}. Select your workspace below or use the navigation menu.
          </p>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: 'var(--space-6)',
        }}
      >
        {hasRole(Role.STUDENT) && (
          <Card
            title="Student Examinations"
            subtitle="Assigned assessments, active attempts, and published grades"
          >
            <p
              style={{
                fontSize: 'var(--font-size-sm)',
                color: 'var(--color-text-secondary)',
                marginBottom: 'var(--space-4)',
              }}
            >
              Review upcoming examination windows, resume an active session, or view released
              grading feedback.
            </p>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <Link to="/student/dashboard" className="btn btn-primary btn-sm">
                My Examinations
              </Link>
              <Link to="/student/results" className="btn btn-secondary btn-sm">
                Published Results
              </Link>
            </div>
          </Card>
        )}

        {(hasRole(Role.INSTRUCTOR) || hasRole(Role.ADMINISTRATOR)) && (
          <Card
            title="Instruction & Grading"
            subtitle="Examination authoring, gradebooks, and integrity review"
          >
            <p
              style={{
                fontSize: 'var(--font-size-sm)',
                color: 'var(--color-text-secondary)',
                marginBottom: 'var(--space-4)',
              }}
            >
              Author examinations, enroll students, grade written responses, and inspect flagged
              attempt telemetry.
            </p>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <Link to="/instructor/dashboard" className="btn btn-primary btn-sm">
                Instructor Workspace
              </Link>
              <Link to="/instructor/grading" className="btn btn-secondary btn-sm">
                Grading Queue
              </Link>
              <Link to="/instructor/integrity" className="btn btn-secondary btn-sm">
                Integrity Review
              </Link>
            </div>
          </Card>
        )}

        {hasRole(Role.ADMINISTRATOR) && (
          <Card
            title="Platform Administration"
            subtitle="Accounts, append-only audit logs, and recording governance"
          >
            <p
              style={{
                fontSize: 'var(--font-size-sm)',
                color: 'var(--color-text-secondary)',
                marginBottom: 'var(--space-4)',
              }}
            >
              Manage institutional roles, verify cryptographic audit chains, and enforce recording
              privacy policies.
            </p>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <Link to="/admin/dashboard" className="btn btn-primary btn-sm">
                Admin Console
              </Link>
              <Link to="/admin/users" className="btn btn-secondary btn-sm">
                Manage Users
              </Link>
              <Link to="/admin/audit-logs" className="btn btn-secondary btn-sm">
                Audit Logs
              </Link>
            </div>
          </Card>
        )}

        <Card title="Account & Security" subtitle="Session identity and multi-factor device">
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-3)',
              marginBottom: 'var(--space-4)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
                Assigned Roles
              </span>
              <div style={{ display: 'flex', gap: 'var(--space-1)', flexWrap: 'wrap' }}>
                {user?.roles?.map(role => (
                  <Badge key={role} variant="primary">
                    {role}
                  </Badge>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
                Account Status
              </span>
              <Badge variant={user?.is_active ? 'success' : 'danger'}>
                {user?.is_active ? 'Active' : 'Disabled'}
              </Badge>
            </div>
          </div>
          <Link to="/mfa/enroll" className="btn btn-outline btn-sm" style={{ width: '100%' }}>
            Manage MFA Device
          </Link>
        </Card>
      </div>
    </div>
  );
};
