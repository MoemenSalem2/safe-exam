import type { RequestParamHandler } from 'express';
import { z } from 'zod';
import { AppError } from './errorHandler.js';

const uuidSchema = z.string().uuid('Invalid identifier format');

/**
 * Express router.param handler that rejects malformed UUID path parameters
 * with HTTP 400 VALIDATION_ERROR before database queries execute.
 */
export function validateUuidParam(label: string): RequestParamHandler {
  return (_req, _res, next, value: string) => {
    if (!uuidSchema.safeParse(value).success) {
      return next(new AppError(400, 'VALIDATION_ERROR', `Invalid ${label} identifier format`));
    }
    next();
  };
}
