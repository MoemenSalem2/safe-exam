import React from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../../components/common/Card.js';

export const NotFoundPage: React.FC = () => {
  return (
    <div style={{ maxWidth: '540px', margin: '4rem auto', textAlign: 'center' }}>
      <Card>
        <span className="badge badge-neutral" style={{ marginBottom: '1rem', fontSize: '0.85rem' }}>
          404 Not Found
        </span>
        <h1 style={{ fontSize: '1.75rem', fontWeight: 700, marginBottom: '0.5rem' }}>
          Page Not Located
        </h1>
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: '1.5rem' }}>
          The requested SafeExam resource or page does not exist or may have moved.
        </p>

        <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
          <Link to="/" className="btn btn-primary">
            SafeExam Home
          </Link>
          <Link to="/app" className="btn btn-secondary">
            Dashboard
          </Link>
        </div>
      </Card>
    </div>
  );
};
