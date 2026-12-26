import React, { useEffect, useRef, useState } from 'react';
import { Outlet, Link, NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../features/auth/useAuth.js';
import { Icon } from '../components/common/Icon.js';
import { useRouteTitle } from '../routes/useRouteTitle.js';

export const PublicLayout: React.FC = () => {
  const { status, user } = useAuth();
  const { pathname } = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useRouteTitle();

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  return (
    <div className="public-layout">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header className="public-header" role="banner">
        <div className="header-inner">
          <Link to="/" className="brand" aria-label="SafeExam Home">
            <span className="brand-shield" aria-hidden="true">
              SE
            </span>
            <span>SafeExam</span>
          </Link>

          <nav className="public-nav" aria-label="Primary Navigation">
            <ul className="public-nav-links">
              <li>
                <NavLink
                  to="/"
                  end
                  className={({ isActive }) => `public-nav-link ${isActive ? 'active' : ''}`}
                >
                  Overview
                </NavLink>
              </li>
              <li>
                <NavLink
                  to="/health"
                  className={({ isActive }) => `public-nav-link ${isActive ? 'active' : ''}`}
                >
                  System Status
                </NavLink>
              </li>
            </ul>

            <div className="public-auth-ctas">
              {status === 'authenticated' && user ? (
                <Link to="/app" className="btn btn-primary btn-sm">
                  Go to Dashboard
                </Link>
              ) : (
                <>
                  <Link to="/login" className="btn btn-secondary btn-sm">
                    Sign In
                  </Link>
                  <Link to="/register" className="btn btn-primary btn-sm">
                    Register
                  </Link>
                </>
              )}
            </div>
          </nav>

          <button
            ref={toggleRef}
            type="button"
            className="public-mobile-toggle"
            aria-label="Toggle public navigation menu"
            aria-expanded={mobileMenuOpen}
            aria-controls="public-mobile-drawer"
            onClick={() => setMobileMenuOpen(prev => !prev)}
          >
            <Icon name={mobileMenuOpen ? 'close' : 'menu'} size={18} />
            <span>Menu</span>
          </button>
        </div>

        <nav
          id="public-mobile-drawer"
          className={`public-mobile-drawer ${mobileMenuOpen ? 'open' : ''}`.trim()}
          aria-label="Mobile Navigation"
        >
          <NavLink
            to="/"
            end
            className={({ isActive }) => `public-mobile-link ${isActive ? 'active' : ''}`}
            onClick={() => setMobileMenuOpen(false)}
          >
            Overview
          </NavLink>
          <NavLink
            to="/health"
            className={({ isActive }) => `public-mobile-link ${isActive ? 'active' : ''}`}
            onClick={() => setMobileMenuOpen(false)}
          >
            System Status
          </NavLink>
          <div
            style={{
              display: 'flex',
              gap: 'var(--space-2)',
              paddingTop: 'var(--space-2)',
              borderTop: '1px solid var(--color-border)',
              flexWrap: 'wrap',
            }}
          >
            {status === 'authenticated' && user ? (
              <Link
                to="/app"
                className="btn btn-primary btn-sm"
                style={{ flex: 1 }}
                onClick={() => setMobileMenuOpen(false)}
              >
                Go to Dashboard
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="btn btn-secondary btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  className="btn btn-primary btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  Register
                </Link>
              </>
            )}
          </div>
        </nav>
      </header>

      <main id="main-content" className="public-main" role="main">
        <Outlet />
      </main>

      <footer className="public-footer" role="contentinfo">
        <p>
          &copy; {new Date().getFullYear()} SafeExam. University Examination &amp; Academic
          Integrity Platform.
        </p>
      </footer>
    </div>
  );
};
