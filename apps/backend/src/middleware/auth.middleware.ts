import { Request, Response, NextFunction } from 'express';
import { authService, AccessTokenPayload } from '../modules/auth/auth.service.js';
import { pool } from '../config/database.js';
import { AppError } from './errorHandler.js';
import { Role } from '@safe-exam/shared';

// Extend Express Request interface to include authenticated user context
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AccessTokenPayload;
    }
  }
}

/**
 * Authentication Middleware:
 * Validates JWT access token, checks expiration, and validates active account & token version
 */
export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next(
      new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing or malformed')
    );
  }

  const token = authHeader.substring(7).trim();
  if (!token) {
    return next(new AppError(401, 'UNAUTHORIZED', 'Access token is required'));
  }

  try {
    const payload = authService.verifyAccessToken(token);

    // Authoritative check of account status, token version, and current roles in PostgreSQL
    const userRes = await pool.query<{
      is_active: boolean;
      token_version: string;
      roles: string[];
    }>(
      `
      SELECT u.is_active, u.token_version,
             COALESCE(
               array_agg(r.name) FILTER (WHERE r.name IS NOT NULL),
               '{}'
             ) AS roles
      FROM users u
      LEFT JOIN user_roles ur ON u.id = ur.user_id
      LEFT JOIN roles r ON ur.role_id = r.id
      WHERE u.id = $1
      GROUP BY u.id, u.is_active, u.token_version;
    `,
      [payload.sub]
    );

    const user = userRes.rows[0];
    if (!user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'User associated with token does not exist'));
    }

    if (!user.is_active) {
      return next(new AppError(401, 'ACCOUNT_DEACTIVATED', 'Account is inactive or disabled'));
    }

    // Verify token version to support instant revocation across all sessions
    if (parseInt(user.token_version, 10) !== payload.token_version) {
      return next(
        new AppError(
          401,
          'TOKEN_REVOKED',
          'Session has been invalidated due to token version change'
        )
      );
    }

    // Attach typed user context with authoritative current database roles
    req.user = {
      ...payload,
      roles: (user.roles || []) as Role[],
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Role-Based Access Control (RBAC) Middleware Guard:
 * Asserts that the authenticated user possesses at least one of the required roles
 */
export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(
        new AppError(401, 'UNAUTHORIZED', 'Authentication required prior to authorization')
      );
    }

    const hasRole = req.user.roles.some(role => allowedRoles.includes(role));
    if (!hasRole) {
      return next(
        new AppError(
          403,
          'FORBIDDEN',
          `Insufficient permissions. Requires one of: [${allowedRoles.join(', ')}]`
        )
      );
    }

    return next();
  };
}
