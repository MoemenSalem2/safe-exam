import React, { useEffect, useRef, useState } from 'react';
import { Outlet, Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Role } from '@safe-exam/shared';
import { useAuth } from '../features/auth/useAuth.js';
import { Badge } from '../components/common/Badge.js';
import { Button } from '../components/common/Button.js';
import { Icon } from '../components/common/Icon.js';
import { useRouteTitle } from '../routes/useRouteTitle.js';

export const AppLayout: React.FC = () => {
  const { user, logout, hasRole } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const closeDrawerRef = useRef<HTMLButtonElement>(null);

  useRouteTitle();

  useEffect(() => {
    setSidebarOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!sidebarOpen) return;
    closeDrawerRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSidebarOpen(false);
        menuToggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [sidebarOpen]);

  const closeSidebar = (restoreFocus = false) => {
    setSidebarOpen(false);
    if (restoreFocus) {
      menuToggleRef.current?.focus();
    }
  };

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      await logout();
      navigate('/login');
    } finally {
      setIsLoggingOut(false);
    }
  };

  const primaryRole = user?.roles?.[0] || Role.STUDENT;

  return (
    <div className="app-layout">
      <a href="#app-content" className="skip-link">
        Skip to application content
      </a>

      <header className="app-topbar" role="banner">
        <div className="app-topbar-left">
          <button
            ref={menuToggleRef}
            type="button"
            className="menu-toggle"
            aria-label="Toggle navigation menu"
            aria-expanded={sidebarOpen}
            aria-controls="app-sidebar"
            onClick={() => setSidebarOpen(prev => !prev)}
          >
            <Icon name="menu" size={18} />
            <span>Menu</span>
          </button>

          <Link to="/app" className="brand" aria-label="SafeExam Dashboard">
            <span className="brand-shield" aria-hidden="true">
              SE
            </span>
            <span>SafeExam</span>
          </Link>
        </div>

        <div className="app-topbar-right">
          {user && (
            <div className="user-profile-badge">
              <div className="user-avatar" aria-hidden="true">
                {(user.first_name?.[0] || 'U').toUpperCase()}
              </div>
              <div className="user-details">
                <span className="user-name">
                  {user.first_name} {user.last_name}
                </span>
                <span className="user-role-label">
                  <Badge
                    variant={
                      primaryRole === Role.ADMINISTRATOR
                        ? 'danger'
                        : primaryRole === Role.INSTRUCTOR
                          ? 'warning'
                          : 'primary'
                    }
                  >
                    {primaryRole}
                  </Badge>
                </span>
              </div>
            </div>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={handleLogout}
            isLoading={isLoggingOut}
            aria-label="Sign out of SafeExam"
          >
            Sign Out
          </Button>
        </div>
      </header>

      <div className="app-body">
        <div
          className={`sidebar-backdrop ${sidebarOpen ? 'open' : ''}`.trim()}
          aria-hidden="true"
          onClick={() => closeSidebar(true)}
        />

        <aside
          id="app-sidebar"
          className={`app-sidebar ${sidebarOpen ? 'open' : ''}`.trim()}
          role="navigation"
          aria-label="Application Navigation"
        >
          <div className="sidebar-mobile-header">
            <span style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>
              {user ? `${user.first_name} ${user.last_name}` : 'Navigation'}
            </span>
            <button
              ref={closeDrawerRef}
              type="button"
              className="modal-close-btn"
              aria-label="Close navigation menu"
              onClick={() => closeSidebar(true)}
            >
              <Icon name="close" size={18} />
            </button>
          </div>

          <div className="sidebar-nav">
            <span className="sidebar-section-title">Navigation</span>
            <NavLink
              to="/app"
              end
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
              onClick={() => closeSidebar(false)}
            >
              Dashboard
            </NavLink>
            <NavLink
              to="/health"
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
              onClick={() => closeSidebar(false)}
            >
              System Health
            </NavLink>
          </div>

          {hasRole(Role.STUDENT) && (
            <div className="sidebar-nav">
              <span className="sidebar-section-title">Student Portal</span>
              <NavLink
                to="/student/dashboard"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                My Examinations
              </NavLink>
              <NavLink
                to="/student/results"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                My Results
              </NavLink>
            </div>
          )}

          {(hasRole(Role.INSTRUCTOR) || hasRole(Role.ADMINISTRATOR)) && (
            <div className="sidebar-nav">
              <span className="sidebar-section-title">Instruction &amp; Proctoring</span>
              <NavLink
                to="/instructor/dashboard"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                Instructor Dashboard
              </NavLink>
              <NavLink
                to="/instructor/exams"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                Exam Management
              </NavLink>
              <NavLink
                to="/instructor/grading"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                Grading &amp; Results
              </NavLink>
              <NavLink
                to="/instructor/integrity"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                Integrity Review
              </NavLink>
            </div>
          )}

          {hasRole(Role.ADMINISTRATOR) && (
            <div className="sidebar-nav">
              <span className="sidebar-section-title">Administration</span>
              <NavLink
                to="/admin/dashboard"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                Admin Dashboard
              </NavLink>
              <NavLink
                to="/admin/users"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                User Management
              </NavLink>
              <NavLink
                to="/admin/audit-logs"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                Audit Integrity Logs
              </NavLink>
              <NavLink
                to="/admin/recordings"
                className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
                onClick={() => closeSidebar(false)}
              >
                Recording Governance
              </NavLink>
            </div>
          )}

          <div className="sidebar-nav" style={{ marginTop: 'auto' }}>
            <span className="sidebar-section-title">Security &amp; MFA</span>
            <NavLink
              to="/mfa/enroll"
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
              onClick={() => closeSidebar(false)}
            >
              MFA Configuration
            </NavLink>
          </div>
        </aside>

        <main id="app-content" className="app-main" role="main">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
