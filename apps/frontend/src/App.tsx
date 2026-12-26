import React from 'react';
import { RouterProvider } from 'react-router-dom';
import { router } from './routes/index.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { AuthProvider } from './features/auth/AuthProvider.js';

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </ErrorBoundary>
  );
};
