import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Button } from '../src/components/common/Button.js';
import { Input } from '../src/components/common/Input.js';
import { Alert } from '../src/components/common/Alert.js';
import { Badge } from '../src/components/common/Badge.js';
import { Card } from '../src/components/common/Card.js';
import { LoadingSpinner } from '../src/components/common/LoadingSpinner.js';

describe('UI & Accessibility Foundation', () => {
  it('should render accessible Button with loading state and disabled behavior', () => {
    const handleClick = vi.fn();
    const { rerender } = render(
      <Button onClick={handleClick} variant="primary" size="md">
        Start Exam
      </Button>
    );

    const button = screen.getByRole('button', { name: 'Start Exam' });
    expect(button).toBeInTheDocument();
    expect(button).not.toBeDisabled();
    expect(button).toHaveClass('btn-primary');

    fireEvent.click(button);
    expect(handleClick).toHaveBeenCalledTimes(1);

    // Rerender in loading state
    rerender(
      <Button onClick={handleClick} isLoading={true}>
        Start Exam
      </Button>
    );

    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
  });

  it('should render accessible Input with label, error message, and aria attributes', () => {
    render(
      <Input
        label="Student Email"
        type="email"
        error="Please provide a valid institutional email"
        helperText="Domain must be .edu"
      />
    );

    const input = screen.getByLabelText('Student Email');
    expect(input).toBeInTheDocument();
    expect(input).toHaveAttribute('type', 'email');
    expect(input).toHaveAttribute('aria-invalid', 'true');

    // Error alert message present
    const errorMsg = screen.getByRole('alert');
    expect(errorMsg).toHaveTextContent('Please provide a valid institutional email');
    expect(input.getAttribute('aria-describedby')).toContain(errorMsg.id);
  });

  it('should render Alert with role="alert" and variant styling', () => {
    render(
      <Alert variant="danger" title="Security Warning">
        Multiple monitors detected. Please disconnect secondary display.
      </Alert>
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('alert-danger');
    expect(alert).toHaveTextContent('Security Warning');
    expect(alert).toHaveTextContent('Multiple monitors detected');
  });

  it('should render Card with title and subtitle headers', () => {
    render(
      <Card title="Exam Parameters" subtitle="45 Minutes Allowed">
        <div>Content block</div>
      </Card>
    );

    expect(screen.getByText('Exam Parameters')).toBeInTheDocument();
    expect(screen.getByText('45 Minutes Allowed')).toBeInTheDocument();
    expect(screen.getByText('Content block')).toBeInTheDocument();
  });

  it('should render Badge with proper variants', () => {
    render(<Badge variant="success">Armed & Monitored</Badge>);
    const badge = screen.getByText('Armed & Monitored');
    expect(badge).toHaveClass('badge-success');
  });

  it('should prevent mid-word wrapping on status badges inside data tables', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/styles/main.css'), 'utf8');
    expect(css).toMatch(
      /\.data-table\s+\.badge\s*\{[^}]*white-space:\s*nowrap;[^}]*overflow-wrap:\s*normal;/s
    );
  });

  it('should render accessible LoadingSpinner with status role and polite announcement', () => {
    render(<LoadingSpinner label="Authenticating biometric feed..." />);
    const spinner = screen.getByRole('status');
    expect(spinner).toHaveAttribute('aria-live', 'polite');
    expect(spinner).toHaveTextContent('Authenticating biometric feed...');
  });
});
