import { Request, Response, NextFunction } from 'express';
import { mfaService } from './mfa.service.js';
import { setRefreshTokenCookie, clearRefreshTokenCookie } from './auth.controller.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  mfaEnrollInputSchema,
  mfaConfirmInputSchema,
  mfaVerifyInputSchema,
  mfaRecoverInputSchema,
  mfaDisableInputSchema,
  mfaReplaceInputSchema,
  mfaRegenerateRecoveryInputSchema,
} from '@safe-exam/shared';

export class MfaController {
  /**
   * GET /api/v1/auth/mfa/status
   * Authenticated endpoint to inspect current MFA status
   */
  async getStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication context missing'));
      }
      res.setHeader('Cache-Control', 'no-store');
      const status = await mfaService.getStatus(req.user.sub);
      res.status(200).json(status);
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/auth/mfa/enroll
   * Authenticated endpoint to initiate MFA enrollment
   */
  async enroll(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication context missing'));
      }
      const parsed = mfaEnrollInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid MFA enrollment payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await mfaService.initiateEnrollment(
        req.user.sub,
        parsed.data.password,
        clientIp
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/auth/mfa/confirm
   * Authenticated endpoint to confirm MFA enrollment
   */
  async confirm(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication context missing'));
      }
      const parsed = mfaConfirmInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid MFA confirmation payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await mfaService.confirmEnrollment(
        req.user.sub,
        parsed.data.totp_code,
        clientIp
      );
      // Enrollment confirmation invalidates active sessions and bumps token_version
      clearRefreshTokenCookie(res);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/auth/mfa/verify
   * Public endpoint to complete login challenge via 6-digit TOTP code
   */
  async verify(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = mfaVerifyInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid MFA verification payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const userAgent = req.headers['user-agent'] as string | undefined;

      const result = await mfaService.verifyLoginChallenge(
        parsed.data.challenge_token,
        parsed.data.totp_code,
        clientIp,
        userAgent
      );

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

  /**
   * POST /api/v1/auth/mfa/recover
   * Public endpoint to complete login challenge via 16-character Crockford Base32 recovery code
   */
  async recover(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = mfaRecoverInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid MFA recovery payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const userAgent = req.headers['user-agent'] as string | undefined;

      const result = await mfaService.recoverLoginChallenge(
        parsed.data.challenge_token,
        parsed.data.recovery_code,
        clientIp,
        userAgent
      );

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

  /**
   * POST /api/v1/auth/mfa/disable
   * Authenticated endpoint to disable MFA with password + TOTP verification
   */
  async disable(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication context missing'));
      }
      const parsed = mfaDisableInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid MFA disable payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await mfaService.disableMfa(
        req.user.sub,
        parsed.data.password,
        parsed.data.totp_code,
        clientIp
      );

      clearRefreshTokenCookie(res);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/auth/mfa/replace
   * Authenticated endpoint to begin replacing existing authenticator
   */
  async replace(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication context missing'));
      }
      const parsed = mfaReplaceInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid MFA replace payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await mfaService.initiateReplacement(
        req.user.sub,
        parsed.data.password,
        {
          currentTotpCode: parsed.data.current_totp_code,
          recoveryCode: parsed.data.recovery_code,
        },
        clientIp
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/auth/mfa/recovery/regenerate
   * Authenticated endpoint to regenerate 8 new recovery codes
   */
  async regenerateRecoveryCodes(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication context missing'));
      }
      const parsed = mfaRegenerateRecoveryInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Invalid recovery codes regeneration payload',
            parsed.error.flatten().fieldErrors
          )
        );
      }
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await mfaService.regenerateRecoveryCodes(
        req.user.sub,
        parsed.data.password,
        parsed.data.totp_code,
        clientIp
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}

export const mfaController = new MfaController();
