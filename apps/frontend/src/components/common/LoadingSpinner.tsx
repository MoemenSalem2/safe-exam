import React from 'react';

export interface LoadingSpinnerProps {
  label?: string;
  fullScreen?: boolean;
}

export const LoadingSpinner: React.FC<LoadingSpinnerProps> = ({
  label = 'Loading SafeExam...',
  fullScreen = false,
}) => {
  if (fullScreen) {
    return (
      <div className="loading-fullscreen" role="status" aria-live="polite">
        <div className="spinner" style={{ width: '2rem', height: '2rem', borderWidth: '3px' }} />
        <p className="loading-text">{label}</p>
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '2rem',
        gap: '0.75rem',
      }}
      role="status"
      aria-live="polite"
    >
      <div className="spinner" />
      <span className="loading-text">{label}</span>
    </div>
  );
};
