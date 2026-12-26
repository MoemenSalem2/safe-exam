import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../../components/common/Card.js';
import { Input } from '../../components/common/Input.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { api, ApiClientError } from '../../services/api.js';

export const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const trimmed = email.trim();
    if (!trimmed) {
      setFieldError('Email address is required');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setFieldError('Please enter a valid email address');
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setFieldError(undefined);

    try {
      const res = await api.forgotPassword({ email: trimmed.toLowerCase() });
      setSubmittedMessage(
        res.message ||
          'If an account exists for that email address, a password reset link has been sent.'
      );
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 429) {
          setError('Too many reset requests. Please wait a minute before trying again.');
        } else {
          setError(err.message || 'Unable to process password reset request.');
        }
      } else {
        setError('A network error occurred while requesting password reset.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-header">
        <h1>Reset Your Password</h1>
        <p>Enter your account email to receive a single-use password reset link</p>
      </div>

      <Card>
        {submittedMessage ? (
          <>
            <Alert variant="success" title="Check Your Email">
              {submittedMessage}
            </Alert>
            <div style={{ marginTop: '1.25rem', textAlign: 'center', fontSize: '0.875rem' }}>
              <Link to="/login" className="btn btn-primary" style={{ width: '100%' }}>
                Return to Sign In
              </Link>
            </div>
          </>
        ) : (
          <>
            {error && (
              <Alert variant="danger" title="Request Failed">
                {error}
              </Alert>
            )}

            <form onSubmit={handleSubmit} noValidate aria-label="Forgot Password Form">
              <Input
                label="Email Address"
                type="email"
                placeholder="you@example.com"
                autoComplete="email"
                value={email}
                onChange={e => {
                  setEmail(e.target.value);
                  if (fieldError) setFieldError(undefined);
                }}
                error={fieldError}
                disabled={isSubmitting}
                required
              />

              <Button
                type="submit"
                variant="primary"
                style={{ width: '100%', marginTop: '1rem' }}
                isLoading={isSubmitting}
                disabled={isSubmitting}
              >
                Send Reset Link
              </Button>
            </form>

            <div style={{ marginTop: '1.5rem', textAlign: 'center', fontSize: '0.875rem' }}>
              <Link to="/login">Back to Sign In</Link>
            </div>
          </>
        )}
      </Card>
    </div>
  );
};
