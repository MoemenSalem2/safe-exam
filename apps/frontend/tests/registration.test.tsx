import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { RegisterPage } from '../src/pages/public/RegisterPage.js';
import { api, ApiClientError } from '../src/services/api.js';
import { Role } from '@safe-exam/shared';

describe('User Registration Page (/register)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const renderComponent = () => {
    return render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>
    );
  };

  it('should render registration form with all required inputs and accessible labels', () => {
    renderComponent();

    expect(screen.getByRole('heading', { name: /create student account/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/^first name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^last name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^institutional email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^confirm password/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create student account/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /sign in here/i })).toHaveAttribute('href', '/login');
  });

  it('should validate required fields and prevent submission when fields are empty', async () => {
    const apiSpy = vi.spyOn(api, 'register');
    renderComponent();

    const submitBtn = screen.getByRole('button', { name: /create student account/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.getByText('First name is required')).toBeInTheDocument();
      expect(screen.getByText('Last name is required')).toBeInTheDocument();
      expect(screen.getByText('Institutional email is required')).toBeInTheDocument();
      expect(screen.getByText('Password is required')).toBeInTheDocument();
    });

    expect(apiSpy).not.toHaveBeenCalled();
  });

  it('should validate email format correctly', async () => {
    const apiSpy = vi.spyOn(api, 'register');
    renderComponent();

    fireEvent.change(screen.getByLabelText(/^first name/i), { target: { value: 'John' } });
    fireEvent.change(screen.getByLabelText(/^last name/i), { target: { value: 'Doe' } });
    fireEvent.change(screen.getByLabelText(/^institutional email/i), {
      target: { value: 'not-an-email' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'ValidPass123!@#' },
    });
    fireEvent.change(screen.getByLabelText(/^confirm password/i), {
      target: { value: 'ValidPass123!@#' },
    });

    fireEvent.click(screen.getByRole('button', { name: /create student account/i }));

    await waitFor(() => {
      expect(screen.getByText('Invalid email address format')).toBeInTheDocument();
    });

    expect(apiSpy).not.toHaveBeenCalled();
  });

  it('should enforce strong password policy (min 12 chars, upper, lower, digit, symbol)', async () => {
    const apiSpy = vi.spyOn(api, 'register');
    renderComponent();

    fireEvent.change(screen.getByLabelText(/^first name/i), { target: { value: 'John' } });
    fireEvent.change(screen.getByLabelText(/^last name/i), { target: { value: 'Doe' } });
    fireEvent.change(screen.getByLabelText(/^institutional email/i), {
      target: { value: 'john@safeexam.edu' },
    });

    // Too short (11 chars)
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: 'Short1!Abcd' } });
    fireEvent.change(screen.getByLabelText(/^confirm password/i), {
      target: { value: 'Short1!Abcd' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create student account/i }));

    await waitFor(() => {
      expect(screen.getByText('Password must be at least 12 characters long')).toBeInTheDocument();
    });

    // Missing uppercase
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'lowercase123!@#' },
    });
    fireEvent.change(screen.getByLabelText(/^confirm password/i), {
      target: { value: 'lowercase123!@#' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create student account/i }));

    await waitFor(() => {
      expect(
        screen.getByText('Password must contain at least one uppercase letter')
      ).toBeInTheDocument();
    });

    // Missing symbol
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'NoSymbolPass1234' },
    });
    fireEvent.change(screen.getByLabelText(/^confirm password/i), {
      target: { value: 'NoSymbolPass1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create student account/i }));

    await waitFor(() => {
      expect(
        screen.getByText('Password must contain at least one special symbol')
      ).toBeInTheDocument();
    });

    expect(apiSpy).not.toHaveBeenCalled();
  });

  it('should validate password confirmation matching', async () => {
    const apiSpy = vi.spyOn(api, 'register');
    renderComponent();

    fireEvent.change(screen.getByLabelText(/^first name/i), { target: { value: 'Alice' } });
    fireEvent.change(screen.getByLabelText(/^last name/i), { target: { value: 'Smith' } });
    fireEvent.change(screen.getByLabelText(/^institutional email/i), {
      target: { value: 'alice@safeexam.edu' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'ValidPass123!@#' },
    });
    fireEvent.change(screen.getByLabelText(/^confirm password/i), {
      target: { value: 'DifferentPass123!@#' },
    });

    fireEvent.click(screen.getByRole('button', { name: /create student account/i }));

    await waitFor(() => {
      expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
    });

    expect(apiSpy).not.toHaveBeenCalled();
  });

  it('should successfully submit valid registration and render confirmation screen', async () => {
    const apiSpy = vi.spyOn(api, 'register').mockResolvedValue({
      user_id: '12345678-1234-1234-1234-123456789abc',
      email: 'student.test@safeexam.edu',
      role: Role.STUDENT,
      created_at: new Date().toISOString(),
    });

    renderComponent();

    fireEvent.change(screen.getByLabelText(/^first name/i), { target: { value: 'Jane' } });
    fireEvent.change(screen.getByLabelText(/^last name/i), { target: { value: 'Doe' } });
    fireEvent.change(screen.getByLabelText(/^institutional email/i), {
      target: { value: 'student.test@safeexam.edu' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'ValidPassword123!' },
    });
    fireEvent.change(screen.getByLabelText(/^confirm password/i), {
      target: { value: 'ValidPassword123!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /create student account/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /account created/i })).toBeInTheDocument();
      expect(screen.getByText(/student\.test@safeexam\.edu/i)).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /sign in with your credentials/i })
      ).toBeInTheDocument();
    });

    expect(apiSpy).toHaveBeenCalledWith({
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'student.test@safeexam.edu',
      password: 'ValidPassword123!',
    });
  });

  it('should handle duplicate email conflict (409 RESOURCE_CONFLICT)', async () => {
    vi.spyOn(api, 'register').mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'RESOURCE_CONFLICT',
        message: 'Email address is already registered',
      })
    );

    renderComponent();

    fireEvent.change(screen.getByLabelText(/^first name/i), { target: { value: 'Jane' } });
    fireEvent.change(screen.getByLabelText(/^last name/i), { target: { value: 'Doe' } });
    fireEvent.change(screen.getByLabelText(/^institutional email/i), {
      target: { value: 'existing@safeexam.edu' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'ValidPassword123!' },
    });
    fireEvent.change(screen.getByLabelText(/^confirm password/i), {
      target: { value: 'ValidPassword123!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /create student account/i }));

    await waitFor(() => {
      expect(
        screen.getByText('This institutional email is already registered. Please sign in.')
      ).toBeInTheDocument();
    });
  });

  it('should handle rate limiting (429 TOO_MANY_REQUESTS)', async () => {
    vi.spyOn(api, 'register').mockRejectedValue(
      new ApiClientError({
        status: 429,
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many authentication requests',
      })
    );

    renderComponent();

    fireEvent.change(screen.getByLabelText(/^first name/i), { target: { value: 'Jane' } });
    fireEvent.change(screen.getByLabelText(/^last name/i), { target: { value: 'Doe' } });
    fireEvent.change(screen.getByLabelText(/^institutional email/i), {
      target: { value: 'student@safeexam.edu' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'ValidPassword123!' },
    });
    fireEvent.change(screen.getByLabelText(/^confirm password/i), {
      target: { value: 'ValidPassword123!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /create student account/i }));

    await waitFor(() => {
      expect(
        screen.getByText('Too many registration requests. Please wait a minute before retrying.')
      ).toBeInTheDocument();
    });
  });

  it('should toggle password visibility when show/hide button is clicked', () => {
    renderComponent();

    const passwordInput = screen.getByLabelText(/^password/i) as HTMLInputElement;
    const toggleBtn = screen.getByRole('button', { name: /show password/i });

    expect(passwordInput.type).toBe('password');
    fireEvent.click(toggleBtn);
    expect(passwordInput.type).toBe('text');
    fireEvent.click(toggleBtn);
    expect(passwordInput.type).toBe('password');
  });
});
