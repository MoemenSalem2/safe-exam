import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card } from '../../components/common/Card.js';
import { Input } from '../../components/common/Input.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { api, ApiClientError } from '../../services/api.js';

export const ResetPasswordPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const token = (searchParams.get('token') || '').trim();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; confirm?: string }>({});
  const [completedMessage, setCompletedMessage] = useState<string | null>(null);

  const validate = (): boolean => {
    const errs: { password?: string; confirm?: string } = {};
    if (!newPassword) {
      errs.password = 'New password is required';
    } else if (newPassword.length < 12) {
      errs.password = 'Password must be at least 12 characters long';
    } else if (newPassword.length > 128) {
      errs.password = 'Password must not exceed 128 characters';
    } else if (!/[A-Z]/.test(newPassword)) {
      errs.password = 'Password must contain at least one uppercase letter';
    } else if (!/[a-z]/.test(newPassword)) {
      errs.password = 'Password must contain at least one lowercase letter';
    } else if (!/[0-9]/.test(newPassword)) {
      errs.password = 'Password must contain at least one numeric digit';
    } else if (!/[^A-Za-z0-9]/.test(newPassword)) {
      errs.password = 'Password must contain at least one special symbol';
    }

    if (newPassword !== confirmPassword) {
      errs.confirm = 'Passwords do not match';
    }

    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || !token) return;
    if (!validate()) return;

    setIsSubmitting(true);
    setError(null);
    setFieldErrors({});

    try {
      const res = await api.resetPassword({ token, new_password: newPassword });
      setCompletedMessage(
        res.message || 'Your password has been updated. All previous sessions have been revoked.'
      );
      setNewPassword('');
      setConfirmPassword('');
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 400 || err.status === 401) {
          setError(err.message || 'This reset link is invalid or has expired.');
        } else if (err.status === 429) {
          setError('Too many reset attempts. Please wait a minute before trying again.');
        } else {
          setError(err.message || 'Unable to reset password.');
        }
      } else {
        setError('A network error occurred while resetting your password.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!token) {
    return (
      <div className="auth-container">
        <div className="auth-header">
          <h1>Password Reset</h1>
          <p>Reset token missing</p>
        </div>
        <Card>
          <Alert variant="warning" title="Invalid Reset Link">
            No password reset token was found in this link. Request a new password reset email to
            continue.
          </Alert>
          <Link to="/forgot-password" className="btn btn-primary" style={{ width: '100%' }}>
            Request New Reset Link
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <div className="auth-container">
      <div className="auth-header">
        <h1>Choose a New Password</h1>
        <p>Use a strong password meeting institutional security standards</p>
      </div>

      <Card>
        {completedMessage ? (
          <>
            <Alert variant="success" title="Password Updated">
              {completedMessage}
            </Alert>
            <Link to="/login" className="btn btn-primary" style={{ width: '100%' }}>
              Sign In with New Password
            </Link>
          </>
        ) : (
          <>
            {error && (
              <Alert variant="danger" title="Reset Failed">
                {error}
              </Alert>
            )}

            <form onSubmit={handleSubmit} noValidate aria-label="Reset Password Form">
              <Input
                label="New Password"
                type={showPassword ? 'text' : 'password'}
                placeholder="At least 12 characters"
                helperText="Min. 12 characters with uppercase, lowercase, digit, and symbol"
                autoComplete="new-password"
                value={newPassword}
                onChange={e => {
                  setNewPassword(e.target.value);
                  if (fieldErrors.password)
                    setFieldErrors(prev => ({ ...prev, password: undefined }));
                }}
                error={fieldErrors.password}
                disabled={isSubmitting}
                required
                rightElement={
                  <button
                    type="button"
                    className="input-suffix-btn"
                    onClick={() => setShowPassword(prev => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                }
              />

              <Input
                label="Confirm New Password"
                type={showPassword ? 'text' : 'password'}
                placeholder="Repeat new password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={e => {
                  setConfirmPassword(e.target.value);
                  if (fieldErrors.confirm)
                    setFieldErrors(prev => ({ ...prev, confirm: undefined }));
                }}
                error={fieldErrors.confirm}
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
                Update Password
              </Button>
            </form>

            <div style={{ marginTop: '1.5rem', textAlign: 'center', fontSize: '0.875rem' }}>
              <Link to="/forgot-password">Request a new reset link</Link>
            </div>
          </>
        )}
      </Card>
    </div>
  );
};
