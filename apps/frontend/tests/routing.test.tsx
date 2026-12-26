import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { Role, AuthUser } from '@safe-exam/shared';
import { AuthContext } from '../src/features/auth/authContext.js';
import { ProtectedRoute } from '../src/routes/ProtectedRoute.js';
import { RoleRoute } from '../src/routes/RoleRoute.js';
import { PublicOnlyRoute } from '../src/routes/PublicOnlyRoute.js';
import { sanitizeInternalRedirectPath } from '../src/routes/redirectSanitizer.js';
import { AuthContextValue } from '../src/types/auth.js';
import { UnauthorizedPage } from '../src/pages/errors/UnauthorizedPage.js';
import { NotFoundPage } from '../src/pages/errors/NotFoundPage.js';

function createMockAuthContext(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    status: 'unauthenticated',
    user: null,
    error: null,
    setSession: vi.fn(),
    clearSession: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
    retryInit: vi.fn().mockResolvedValue(undefined),
    getAccessToken: vi.fn().mockReturnValue(null),
    hasRole: vi.fn().mockImplementation((...roles: Role[]) => {
      const userRoles = overrides.user?.roles || [];
      return roles.some(r => userRoles.includes(r));
    }),
    ...overrides,
  };
}

const mockStudent: AuthUser = {
  id: '22222222-3333-4444-5555-666666666666',
  email: 'student@exam.edu',
  first_name: 'Bob',
  last_name: 'Jones',
  roles: [Role.STUDENT],
  recording_exempt: false,
  is_active: true,
  created_at: new Date().toISOString(),
};

const mockInstructor: AuthUser = {
  id: '33333333-4444-5555-6666-777777777777',
  email: 'prof@exam.edu',
  first_name: 'Carol',
  last_name: 'Danvers',
  roles: [Role.INSTRUCTOR],
  recording_exempt: false,
  is_active: true,
  created_at: new Date().toISOString(),
};

describe('Routing & Access Control Guards', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('should redirect unauthenticated users from protected routes to /login with state', () => {
    const authValue = createMockAuthContext({ status: 'unauthenticated' });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/app']}>
          <Routes>
            <Route path="/login" element={<div>Login Page Target</div>} />
            <Route element={<ProtectedRoute />}>
              <Route path="/app" element={<div>Secret Dashboard</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    expect(screen.getByText('Login Page Target')).toBeInTheDocument();
    expect(screen.queryByText('Secret Dashboard')).not.toBeInTheDocument();
  });

  it('should allow authenticated users into protected routes', () => {
    const authValue = createMockAuthContext({
      status: 'authenticated',
      user: mockStudent,
    });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/app']}>
          <Routes>
            <Route path="/login" element={<div>Login Page Target</div>} />
            <Route element={<ProtectedRoute />}>
              <Route path="/app" element={<div>Secret Dashboard</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    expect(screen.getByText('Secret Dashboard')).toBeInTheDocument();
    expect(screen.queryByText('Login Page Target')).not.toBeInTheDocument();
  });

  it('should redirect authenticated users away from public-only routes (/login) to /app', () => {
    const authValue = createMockAuthContext({
      status: 'authenticated',
      user: mockStudent,
    });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/app" element={<div>Dashboard Target</div>} />
            <Route element={<PublicOnlyRoute />}>
              <Route path="/login" element={<div>Login Form</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    expect(screen.getByText('Dashboard Target')).toBeInTheDocument();
    expect(screen.queryByText('Login Form')).not.toBeInTheDocument();
  });

  it('should redirect users lacking required role to /unauthorized', () => {
    // Student trying to access instructor-only route
    const authValue = createMockAuthContext({
      status: 'authenticated',
      user: mockStudent,
    });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/instructor/exams']}>
          <Routes>
            <Route path="/unauthorized" element={<UnauthorizedPage />} />
            <Route element={<RoleRoute allowedRoles={[Role.INSTRUCTOR]} />}>
              <Route path="/instructor/exams" element={<div>Instructor Exam Management</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    expect(screen.getByText('Access Restricted')).toBeInTheDocument();
    expect(screen.getByText(/403 Forbidden/i)).toBeInTheDocument();
    expect(screen.queryByText('Instructor Exam Management')).not.toBeInTheDocument();
  });

  it('should permit access when user possesses the required role', () => {
    // Instructor accessing instructor route
    const authValue = createMockAuthContext({
      status: 'authenticated',
      user: mockInstructor,
    });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/instructor/exams']}>
          <Routes>
            <Route path="/unauthorized" element={<UnauthorizedPage />} />
            <Route element={<RoleRoute allowedRoles={[Role.INSTRUCTOR]} />}>
              <Route path="/instructor/exams" element={<div>Instructor Exam Management</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    expect(screen.getByText('Instructor Exam Management')).toBeInTheDocument();
    expect(screen.queryByText('Access Restricted')).not.toBeInTheDocument();
  });

  it('should render 404 NotFoundPage for unmatched routes', () => {
    const authValue = createMockAuthContext({ status: 'unauthenticated' });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/completely/invalid/route']}>
          <Routes>
            <Route path="/" element={<div>Home</div>} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    expect(screen.getByText('Page Not Located')).toBeInTheDocument();
    expect(screen.getByText(/404 Not Found/i)).toBeInTheDocument();
  });

  it('should reject external, protocol-relative, and backslash-manipulated redirect targets', () => {
    expect(sanitizeInternalRedirectPath('https://evil.example/phish')).toBe('/app');
    expect(sanitizeInternalRedirectPath('http://evil.example/phish')).toBe('/app');
    expect(sanitizeInternalRedirectPath('//evil.example/phish')).toBe('/app');
    expect(sanitizeInternalRedirectPath('\\\\evil.example\\phish')).toBe('/app');
    expect(sanitizeInternalRedirectPath('/\\evil.example')).toBe('/app');
    expect(sanitizeInternalRedirectPath('javascript:alert(1)')).toBe('/app');
    expect(sanitizeInternalRedirectPath('/student/dashboard')).toBe('/student/dashboard');
    expect(sanitizeInternalRedirectPath('/admin/users/123')).toBe('/admin/users/123');

    const authValue = createMockAuthContext({
      status: 'authenticated',
      user: mockStudent,
    });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter
          initialEntries={[
            { pathname: '/login', state: { from: { pathname: '/\\evil.example' } } },
          ]}
        >
          <Routes>
            <Route path="/app" element={<div>Safe App Fallback</div>} />
            <Route element={<PublicOnlyRoute />}>
              <Route path="/login" element={<div>Login Form</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    expect(screen.getByText('Safe App Fallback')).toBeInTheDocument();
  });
});
