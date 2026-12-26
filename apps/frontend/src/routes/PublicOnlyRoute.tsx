import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../features/auth/useAuth.js';
import { LoadingSpinner } from '../components/common/LoadingSpinner.js';
import { sanitizeInternalRedirectPath } from './redirectSanitizer.js';

export const PublicOnlyRoute: React.FC = () => {
  const { status } = useAuth();
  const location = useLocation();

  if (status === 'initializing') {
    return <LoadingSpinner label="Checking authentication..." fullScreen />;
  }

  if (status === 'authenticated') {
    const rawFrom = (location.state as { from?: Location })?.from?.pathname;
    const from = sanitizeInternalRedirectPath(rawFrom, '/app');
    return <Navigate to={from} replace />;
  }

  return <Outlet />;
};
