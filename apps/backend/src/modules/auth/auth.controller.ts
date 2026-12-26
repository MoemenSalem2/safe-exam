import { Request, Response, NextFunction } from 'express';
import { authService } from './auth.service.js';
import { passwordResetService } from './passwordReset.service.js';
import { ssoService } from './sso.service.js';
import { env } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  registerStudentSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  AUTH_COOKIE_CONSTANTS,
} from '@safe-exam/shared';

export function getRefreshCookieConfig(isProd: boolean): {
  name: string;
  options: {
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'strict';
    path: string;
    maxAge: number;
  };
} {
  const name = isProd
    ? AUTH_COOKIE_CONSTANTS.PROD_COOKIE_NAME
    : AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME;

  return {
    name,
    options: {
      httpOnly: true,
      secure: isProd,
      sameSite: 'strict' as const,
      path: AUTH_COOKIE_CONSTANTS.COOKIE_PATH,
      maxAge: AUTH_COOKIE_CONSTANTS.COOKIE_MAX_AGE_MS,
      // Domain is intentionally omitted to default strictly to current host
    },
  };
}

export function setRefreshTokenCookie(res: Response, token: string, forceProd?: boolean): void {
  const isProd = forceProd !== undefined ? forceProd : env.NODE_ENV === 'production';
  const { name, options } = getRefreshCookieConfig(isProd);

  res.cookie(name, token, options);
}

export function clearRefreshTokenCookie(res: Response, forceProd?: boolean): void {
  const isProd = forceProd !== undefined ? forceProd : env.NODE_ENV === 'production';
  const { name, options } = getRefreshCookieConfig(isProd);

  res.clearCookie(name, {
    httpOnly: options.httpOnly,
    secure: options.secure,
    sameSite: options.sameSite,
    path: options.path,
  });

  // If not in prod, also clear production name if present
  if (!isProd) {
    res.clearCookie(AUTH_COOKIE_CONSTANTS.PROD_COOKIE_NAME, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: AUTH_COOKIE_CONSTANTS.COOKIE_PATH,
    });
  }
}

export function getRefreshTokenFromRequest(req: Request): string | undefined {
  if (req.cookies) {
    const isProd = env.NODE_ENV === 'production';
    const activeName = isProd
      ? AUTH_COOKIE_CONSTANTS.PROD_COOKIE_NAME
      : AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME;

    if (req.cookies[activeName]) {
      return req.cookies[activeName];
    }
    if (req.cookies[AUTH_COOKIE_CONSTANTS.PROD_COOKIE_NAME]) {
      return req.cookies[AUTH_COOKIE_CONSTANTS.PROD_COOKIE_NAME];
    }
    if (req.cookies[AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME]) {
      return req.cookies[AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME];
    }
  }
  return undefined;
}

export class AuthController {
  async register(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = registerStudentSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid student registration payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }

      const result = await authService.registerStudent(parsed.data);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }

  async login(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid login credentials payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }

      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const userAgent = req.headers['user-agent'] as string | undefined;

      const result = await authService.login(parsed.data, clientIp, userAgent);

      res.setHeader('Cache-Control', 'no-store');

      if (result.mfa_required) {
        res.status(200).json({
          mfa_required: true,
          challenge_token: result.challenge_token,
          expires_at: result.expires_at,
        });
        return;
      }

      setRefreshTokenCookie(res, result.refresh_token);

      res.status(200).json({
        access_token: result.access_token,
        token_type: 'Bearer',
        expires_in: result.expires_in,
        user: result.user,
      });
    } catch (err) {
      next(err);
    }
  }

  async refresh(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const rawToken = getRefreshTokenFromRequest(req);
      if (!rawToken) {
        return next(
          new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token cookie is missing or malformed')
        );
      }

      const result = await authService.rotateRefreshToken(rawToken);

      res.setHeader('Cache-Control', 'no-store');
      setRefreshTokenCookie(res, result.refresh_token);

      res.status(200).json({
        access_token: result.access_token,
        token_type: 'Bearer',
        expires_in: result.expires_in,
      });
    } catch (err) {
      // If breach or invalid token, ensure cookie is cleared
      clearRefreshTokenCookie(res);
      next(err);
    }
  }

  async logout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const rawToken = getRefreshTokenFromRequest(req);
      if (rawToken) {
        await authService.logout(rawToken);
      }
      clearRefreshTokenCookie(res);
      res.status(204).end();
    } catch (err) {
      clearRefreshTokenCookie(res);
      next(err);
    }
  }

  async me(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication context missing'));
      }

      res.setHeader('Cache-Control', 'no-store');
      const user = await authService.getCurrentUser(req.user.sub);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  }

  async forgotPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = forgotPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid password reset request payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await passwordResetService.requestPasswordReset(parsed.data.email, clientIp);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async resetPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = resetPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid password reset payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await passwordResetService.resetPassword(
        parsed.data.token,
        parsed.data.new_password,
        clientIp
      );
      clearRefreshTokenCookie(res);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  getSsoConfig(_req: Request, res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(ssoService.getPublicConfig());
  }

  async ssoLogin(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const redirectUrl = await ssoService.initiateLogin();
      res.redirect(302, redirectUrl);
    } catch (err) {
      next(err);
    }
  }

  async ssoCallback(req: Request, res: Response, next: NextFunction): Promise<void> {
    const baseUrl = env.APP_PUBLIC_URL.replace(/\/+$/, '');
    try {
      if (!ssoService.isEnabled()) {
        throw new AppError(
          503,
          'SSO_DISABLED',
          'Single Sign-On is not enabled on this deployment.'
        );
      }
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const code = typeof req.query.code === 'string' ? req.query.code : undefined;
      const state = typeof req.query.state === 'string' ? req.query.state : undefined;
      const providerError = typeof req.query.error === 'string' ? req.query.error : undefined;

      const result = await ssoService.handleCallback(
        { code, state, error: providerError },
        clientIp
      );
      setRefreshTokenCookie(res, result.refresh_token);
      res.redirect(302, `${baseUrl}/auth/sso/callback`);
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 503) {
        return next(err);
      }
      const errorCode = err instanceof AppError ? err.code : 'SSO_CALLBACK_FAILED';
      res.redirect(302, `${baseUrl}/login?sso_error=${encodeURIComponent(errorCode)}`);
    }
  }
}

export const authController = new AuthController();
