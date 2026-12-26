import React, { forwardRef, useId } from 'react';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  helperText?: string;
  rightElement?: React.ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, helperText, rightElement, id, className = '', ...rest }, ref) => {
    const generatedId = useId();
    const inputId = id || generatedId;
    const errorId = inputId && error ? `${inputId}-error` : undefined;
    const helperId = inputId && helperText ? `${inputId}-helper` : undefined;

    return (
      <div className="form-group">
        {label && (
          <label htmlFor={inputId} className="form-label">
            {label}
          </label>
        )}
        {rightElement ? (
          <div className="input-wrapper">
            <input
              ref={ref}
              id={inputId}
              className={`form-input ${className}`.trim()}
              aria-invalid={Boolean(error)}
              aria-describedby={[errorId, helperId].filter(Boolean).join(' ') || undefined}
              {...rest}
            />
            {rightElement}
          </div>
        ) : (
          <input
            ref={ref}
            id={inputId}
            className={`form-input ${className}`.trim()}
            aria-invalid={Boolean(error)}
            aria-describedby={[errorId, helperId].filter(Boolean).join(' ') || undefined}
            {...rest}
          />
        )}
        {error && (
          <span id={errorId} className="form-error" role="alert">
            {error}
          </span>
        )}
        {!error && helperText && (
          <span id={helperId} className="form-helper">
            {helperText}
          </span>
        )}
      </div>
    );
  }
);

Input.displayName = 'Input';
