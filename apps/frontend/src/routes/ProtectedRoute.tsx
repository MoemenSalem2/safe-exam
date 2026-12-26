import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../features/auth/useAuth.js';
import { LoadingSpinner } from '../components/common/LoadingSpinner.js';

export const ProtectedRoute: React.FC = () => {
  const { status } = useAuth();
  const location = useLocation();

  if (status === 'initializing') {
    return <LoadingSpinner label="Verifying session..." fullScreen />;
  }

  if (status === 'unavailable') {
    return <Navigate to="/unavailable" state={{ from: location }} replace />;
  }

  if (status === 'unauthenticated') {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <Outlet />;
};
