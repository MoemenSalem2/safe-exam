import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Card } from '../../components/common/Card.js';
import { Input } from '../../components/common/Input.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { api, ApiClientError } from '../../services/api.js';

interface FormState {
  first_name: string;
  last_name: string;
  email: string;
  password: string;
  password_confirm: string;
}

interface FormErrors {
  first_name?: string;
  last_name?: string;
  email?: string;
  password?: string;
  password_confirm?: string;
  general?: string;
}

export const RegisterPage: React.FC = () => {
  const navigate = useNavigate();
  const [formData, setFormData] = useState<FormState>({
    first_name: '',
    last_name: '',
    email: '',
    password: '',
    password_confirm: '',
  });

  const [errors, setErrors] = useState<FormErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [registeredEmail, setRegisteredEmail] = useState<string | null>(null);

  const validate = (): boolean => {
    const nextErrors: FormErrors = {};

    if (!formData.first_name.trim()) {
      nextErrors.first_name = 'First name is required';
    } else if (formData.first_name.trim().length > 100) {
      nextErrors.first_name = 'First name cannot exceed 100 characters';
    }

    if (!formData.last_name.trim()) {
      nextErrors.last_name = 'Last name is required';
    } else if (formData.last_name.trim().length > 100) {
      nextErrors.last_name = 'Last name cannot exceed 100 characters';
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!formData.email.trim()) {
      nextErrors.email = 'Institutional email is required';
    } else if (!emailRegex.test(formData.email.trim())) {
      nextErrors.email = 'Invalid email address format';
    } else if (formData.email.trim().length > 255) {
      nextErrors.email = 'Email cannot exceed 255 characters';
    }

    // Backend password complexity: >=12 chars, 1 uppercase, 1 lowercase, 1 digit, 1 special symbol
    const pwd = formData.password;
    if (!pwd) {
      nextErrors.password = 'Password is required';
    } else if (pwd.length < 12) {
      nextErrors.password = 'Password must be at least 12 characters long';
    } else if (pwd.length > 128) {
      nextErrors.password = 'Password must not exceed 128 characters';
    } else if (!/[A-Z]/.test(pwd)) {
      nextErrors.password = 'Password must contain at least one uppercase letter';
    } else if (!/[a-z]/.test(pwd)) {
      nextErrors.password = 'Password must contain at least one lowercase letter';
    } else if (!/[0-9]/.test(pwd)) {
      nextErrors.password = 'Password must contain at least one numeric digit';
    } else if (!/[^A-Za-z0-9]/.test(pwd)) {
      nextErrors.password = 'Password must contain at least one special symbol';
    }

    if (formData.password !== formData.password_confirm) {
      nextErrors.password_confirm = 'Passwords do not match';
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleChange = (field: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData(prev => ({ ...prev, [field]: e.target.value }));
    if (errors[field]) {
      setErrors(prev => ({ ...prev, [field]: undefined }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (!validate()) {
      return;
    }

    setIsSubmitting(true);
    setErrors({});

    try {
      const res = await api.register({
        first_name: formData.first_name.trim(),
        last_name: formData.last_name.trim(),
        email: formData.email.trim().toLowerCase(),
        password: formData.password,
      });

      setRegisteredEmail(res.email);
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 409 || err.code === 'RESOURCE_CONFLICT') {
          setErrors({
            email: 'This institutional email is already registered. Please sign in.',
          });
        } else if (err.status === 400 && err.details && typeof err.details === 'object') {
          const fieldErrors = err.details as Record<string, string[]>;
          const mapped: FormErrors = {};
          if (fieldErrors.first_name) mapped.first_name = fieldErrors.first_name[0];
          if (fieldErrors.last_name) mapped.last_name = fieldErrors.last_name[0];
          if (fieldErrors.email) mapped.email = fieldErrors.email[0];
          if (fieldErrors.password) mapped.password = fieldErrors.password[0];
          mapped.general = err.message || 'Validation error in submitted registration.';
          setErrors(mapped);
        } else if (err.status === 429) {
          setErrors({
            general: 'Too many registration requests. Please wait a minute before retrying.',
          });
        } else if (err.isOutage()) {
          setErrors({
            general: 'Authentication service is temporarily unavailable. Please try again shortly.',
          });
        } else {
          setErrors({
            general: err.message || 'Failed to complete registration. Please try again.',
          });
        }
      } else {
        setErrors({
          general: 'An unexpected connection error occurred during registration.',
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (registeredEmail) {
    return (
      <div className="auth-container">
        <div className="auth-header">
          <h1>Account Created</h1>
          <p>Your student account has been successfully initialized</p>
        </div>

        <Card title="Registration Successful" subtitle="Welcome to SafeExam Platform">
          <Alert variant="success" title="Verification Complete">
            Account for <strong>{registeredEmail}</strong> has been registered. You can now log in
            to view scheduled exams and access your student dashboard.
          </Alert>

          <Button
            type="button"
            variant="primary"
            style={{ width: '100%', marginTop: '1.5rem' }}
            onClick={() => navigate('/login')}
          >
            Sign In with Your Credentials
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="auth-container">
      <div className="auth-header">
        <h1>Create Student Account</h1>
        <p>Register to participate in authenticated examinations</p>
      </div>

      <Card>
        {errors.general && (
          <Alert variant="danger" title="Registration Error">
            {errors.general}
          </Alert>
        )}

        <form onSubmit={handleSubmit} noValidate aria-label="Registration Form">
          <Input
            label="First Name"
            type="text"
            placeholder="First name"
            value={formData.first_name}
            onChange={handleChange('first_name')}
            error={errors.first_name}
            autoComplete="given-name"
            disabled={isSubmitting}
            required
          />

          <Input
            label="Last Name"
            type="text"
            placeholder="Last name"
            value={formData.last_name}
            onChange={handleChange('last_name')}
            error={errors.last_name}
            autoComplete="family-name"
            disabled={isSubmitting}
            required
          />

          <Input
            label="Institutional Email"
            type="email"
            placeholder="you@example.com"
            value={formData.email}
            onChange={handleChange('email')}
            error={errors.email}
            helperText="Must be a valid university or institutional email"
            autoComplete="email"
            disabled={isSubmitting}
            required
          />

          <Input
            label="Password"
            type={showPassword ? 'text' : 'password'}
            placeholder="At least 12 characters"
            value={formData.password}
            onChange={handleChange('password')}
            error={errors.password}
            helperText="Min. 12 characters with uppercase, lowercase, digit, and symbol"
            autoComplete="new-password"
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
            label="Confirm Password"
            type={showPassword ? 'text' : 'password'}
            placeholder="Repeat password"
            value={formData.password_confirm}
            onChange={handleChange('password_confirm')}
            error={errors.password_confirm}
            autoComplete="new-password"
            disabled={isSubmitting}
            required
          />

          <Button
            type="submit"
            variant="primary"
            style={{ width: '100%', marginTop: '1rem' }}
            disabled={isSubmitting}
            isLoading={isSubmitting}
          >
            Create Student Account
          </Button>
        </form>

        <div style={{ marginTop: '1.5rem', textAlign: 'center', fontSize: '0.875rem' }}>
          <span style={{ color: 'var(--color-text-muted)' }}>Already registered? </span>
          <Link to="/login">Sign in here</Link>
        </div>
      </Card>
    </div>
  );
};
