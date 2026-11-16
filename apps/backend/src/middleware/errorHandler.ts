import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env.js';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown> | null;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown> | null
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction
): void {
  const timestamp = new Date().toISOString();

  // Custom AppError
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details ?? null,
        timestamp,
      },
    });
    return;
  }

  // Zod Validation Error
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request payload failed schema validation.',
        details: { issues: err.errors },
        timestamp,
      },
    });
    return;
  }

  // JSON Body Parser Syntax Error
  if (err instanceof SyntaxError && 'status' in err && (err as { status: number }).status === 400) {
    res.status(400).json({
      error: {
        code: 'INVALID_JSON_PAYLOAD',
        message: 'Malformed JSON provided in request body.',
        details: null,
        timestamp,
      },
    });
    return;
  }

  // Unexpected / Unhandled Error
  const errorMessage =
    env.NODE_ENV === 'development' && err instanceof Error
      ? err.message
      : 'An unexpected internal error occurred.';

  // eslint-disable-next-line no-console
  console.error('Unhandled application exception:', err);

  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: errorMessage,
      details: null,
      timestamp,
    },
  });
}
