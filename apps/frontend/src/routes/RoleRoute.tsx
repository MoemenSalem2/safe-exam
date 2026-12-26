import React from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { Role } from '@safe-exam/shared';
import { useAuth } from '../features/auth/useAuth.js';
import { LoadingSpinner } from '../components/common/LoadingSpinner.js';

export interface RoleRouteProps {
  allowedRoles: Role[];
}

export const RoleRoute: React.FC<RoleRouteProps> = ({ allowedRoles }) => {
  const { status, hasRole } = useAuth();

  if (status === 'initializing') {
    return <LoadingSpinner label="Verifying permissions..." fullScreen />;
  }

  if (status === 'unauthenticated') {
    return <Navigate to="/login" replace />;
  }

  if (!hasRole(...allowedRoles)) {
    return <Navigate to="/unauthorized" replace />;
  }

  return <Outlet />;
};
