import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env.js';
import { AppError } from './errorHandler.js';
import { AUTH_COOKIE_CONSTANTS } from '@safe-exam/shared';

/**
 * Cookie-Based CSRF & Origin Validation Guard:
 * Protects cookie-authenticated, state-changing endpoints (e.g. POST /refresh, POST /logout).
 *
 * Enforcement Rules:
 * 1. If Origin is present:
 *    - Rejects 'null' or literal 'NULL' strings (sandboxed iframes, privacy redirects).
 *    - Requires exact match against configured trusted origins in env.CORS_ORIGIN.
 *    - Rejects sibling subdomains, untrusted domains, or malformed origins.
 * 2. If Origin is absent:
 *    - Validates Referer against the configured trusted origin.
 * 3. If neither Origin nor Referer establishes a trusted origin:
 *    - For cookie-authenticated requests (browser sending refresh token cookies),
 *      rejects with 403 CSRF_FORBIDDEN. Missing Origin/Referer is strictly NOT a bypass.
 * 4. For requests with zero authentication cookies:
 *    - Proceeds to controller which enforces the mandatory refresh cookie contract
 *      (rejecting with 401 INVALID_REFRESH_TOKEN per Phase 2 specification).
 */
export function verifyCookieOrigin(req: Request, _res: Response, next: NextFunction): void {
  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map(o => o.trim())
    .filter(Boolean);

  const rawOrigin = req.headers.origin;
  const rawReferer = req.headers.referer;

  const hasAuthCookie = Boolean(
    req.cookies &&
    (req.cookies[AUTH_COOKIE_CONSTANTS.PROD_COOKIE_NAME] ||
      req.cookies[AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME])
  );

  if (rawOrigin !== undefined) {
    // Reject literal 'null' string (sandboxed iframes, privacy redirects)
    if (rawOrigin === 'null' || rawOrigin.toLowerCase() === 'null') {
      return next(
        new AppError(
          403,
          'CSRF_FORBIDDEN',
          'Origin null is not permitted for authenticated state-changing requests'
        )
      );
    }

    // Require exact match against allowed origins (rejects sibling subdomains, untrusted hosts)
    if (!allowedOrigins.includes(rawOrigin)) {
      return next(
        new AppError(
          403,
          'CSRF_FORBIDDEN',
          `Untrusted origin '${rawOrigin}' rejected by CSRF protection policy`
        )
      );
    }

    return next();
  }

  // Referer fallback when Origin is absent
  if (rawReferer) {
    try {
      const refererUrl = new URL(rawReferer);
      const refererOrigin = refererUrl.origin;

      if (!allowedOrigins.includes(refererOrigin)) {
        return next(
          new AppError(
            403,
            'CSRF_FORBIDDEN',
            `Untrusted referer origin '${refererOrigin}' rejected by CSRF protection policy`
          )
        );
      }

      return next();
    } catch {
      return next(
        new AppError(
          403,
          'CSRF_FORBIDDEN',
          'Malformed Referer header rejected by CSRF protection policy'
        )
      );
    }
  }

  if (hasAuthCookie) {
    return next(
      new AppError(
        403,
        'CSRF_FORBIDDEN',
        'Cookie-authenticated requests require a verified Origin or Referer header'
      )
    );
  }

  // Without auth cookies, let the controller return 401 INVALID_REFRESH_TOKEN
  return next();
}
