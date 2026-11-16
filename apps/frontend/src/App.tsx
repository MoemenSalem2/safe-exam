import React from 'react';
import { RouterProvider } from 'react-router-dom';
import { router } from './routes/index.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <RouterProvider router={router} />
    </ErrorBoundary>
  );
};
