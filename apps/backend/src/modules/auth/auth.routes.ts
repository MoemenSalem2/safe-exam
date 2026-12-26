import { Router } from 'express';
import { authController } from './auth.controller.js';
import { mfaController } from './mfa.controller.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { verifyCookieOrigin } from '../../middleware/csrf.middleware.js';
import { createRateLimiter } from '../../middleware/rateLimiter.js';

export const authRouter = Router();

const authRateLimiter = createRateLimiter({
  prefix: 'auth',
  windowMs: 60 * 1000,
  max: 10,
  message: 'Too many authentication requests. Please try again later.',
});

export const loginRateLimiter = createRateLimiter({
  prefix: 'auth-login',
  windowMs: 60 * 1000,
  max: 5,
  message: 'Too many login attempts. Please try again later.',
});

const refreshRateLimiter = createRateLimiter({
  prefix: 'auth-refresh',
  windowMs: 60 * 1000,
  max: 60,
  message: 'Too many token refresh requests. Please try again later.',
});

authRouter.post('/register', authRateLimiter, (req, res, next) =>
  authController.register(req, res, next)
);

authRouter.post('/login', loginRateLimiter, (req, res, next) =>
  authController.login(req, res, next)
);

authRouter.post('/refresh', refreshRateLimiter, verifyCookieOrigin, (req, res, next) =>
  authController.refresh(req, res, next)
);

authRouter.post('/logout', verifyCookieOrigin, (req, res, next) =>
  authController.logout(req, res, next)
);

authRouter.post('/forgot-password', authRateLimiter, (req, res, next) =>
  authController.forgotPassword(req, res, next)
);

authRouter.post('/reset-password', authRateLimiter, (req, res, next) =>
  authController.resetPassword(req, res, next)
);

authRouter.get('/sso/config', (req, res) => authController.getSsoConfig(req, res));

authRouter.get('/sso/login', authRateLimiter, (req, res, next) =>
  authController.ssoLogin(req, res, next)
);

authRouter.get('/sso/callback', authRateLimiter, (req, res, next) =>
  authController.ssoCallback(req, res, next)
);

authRouter.get('/me', authenticate, (req, res, next) => authController.me(req, res, next));

// Multi-Factor Authentication (MFA) endpoints
authRouter.get('/mfa/status', authenticate, (req, res, next) =>
  mfaController.getStatus(req, res, next)
);

// MFA Enrollment Initiation (Protected, CSRF origin checked)
authRouter.post(
  '/mfa/enroll',
  authRateLimiter,
  authenticate,
  verifyCookieOrigin,
  (req, res, next) => mfaController.enroll(req, res, next)
);

// MFA Enrollment Confirmation (Protected, CSRF origin checked)
authRouter.post(
  '/mfa/confirm',
  authRateLimiter,
  authenticate,
  verifyCookieOrigin,
  (req, res, next) => mfaController.confirm(req, res, next)
);

// MFA Login Challenge Verification - TOTP (Public)
authRouter.post('/mfa/verify', authRateLimiter, (req, res, next) =>
  mfaController.verify(req, res, next)
);

// MFA Login Challenge Recovery - Crockford Base32 Code (Public)
authRouter.post('/mfa/recover', authRateLimiter, (req, res, next) =>
  mfaController.recover(req, res, next)
);

// MFA Disable (Protected, CSRF origin checked)
authRouter.post(
  '/mfa/disable',
  authRateLimiter,
  authenticate,
  verifyCookieOrigin,
  (req, res, next) => mfaController.disable(req, res, next)
);

// MFA Replace Authenticator Initiation (Protected, CSRF origin checked)
authRouter.post(
  '/mfa/replace',
  authRateLimiter,
  authenticate,
  verifyCookieOrigin,
  (req, res, next) => mfaController.replace(req, res, next)
);

// MFA Recovery Codes Regeneration (Canonical: /mfa/recovery-codes/regenerate; Alias: /mfa/recovery/regenerate)
authRouter.post(
  ['/mfa/recovery-codes/regenerate', '/mfa/recovery/regenerate'],
  authRateLimiter,
  authenticate,
  verifyCookieOrigin,
  (req, res, next) => mfaController.regenerateRecoveryCodes(req, res, next)
);
