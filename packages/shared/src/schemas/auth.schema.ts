import { z } from 'zod';
import { Role } from '../types/enums.js';

/**
 * Strong password complexity:
 * - Minimum 12 characters
 * - At least one uppercase letter
 * - At least one lowercase letter
 * - At least one numeric digit
 * - At least one special symbol
 */
export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters long')
  .max(128, 'Password must not exceed 128 characters')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[0-9]/, 'Password must contain at least one numeric digit')
  .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special symbol');

/**
 * Student Self-Registration Request Schema
 */
export const registerStudentSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Invalid email address format')
    .max(255, 'Email cannot exceed 255 characters'),
  password: passwordSchema,
  first_name: z
    .string()
    .trim()
    .min(1, 'First name is required')
    .max(100, 'First name cannot exceed 100 characters'),
  last_name: z
    .string()
    .trim()
    .min(1, 'Last name is required')
    .max(100, 'Last name cannot exceed 100 characters'),
});

export type RegisterStudentInput = z.infer<typeof registerStudentSchema>;

/**
 * User Login Request Schema
 */
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address format'),
  password: z.string().min(1, 'Password is required'),
});

export type LoginInput = z.infer<typeof loginSchema>;

/**
 * Safe User Profile Representation (zero secrets leaked)
 */
export const authUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  first_name: z.string(),
  last_name: z.string(),
  roles: z.array(z.nativeEnum(Role)),
  recording_exempt: z.boolean(),
  is_active: z.boolean(),
  created_at: z.string(),
});

export type AuthUser = z.infer<typeof authUserSchema>;

/**
 * Login Success Response Payload
 */
export const loginResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal('Bearer'),
  expires_in: z.number(),
  user: authUserSchema,
});

export type LoginResponse = z.infer<typeof loginResponseSchema>;

/**
 * Token Refresh Success Response Payload
 */
export const refreshResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal('Bearer'),
  expires_in: z.number(),
});

export type RefreshResponse = z.infer<typeof refreshResponseSchema>;

// Multi-Factor Authentication (MFA) Schemas

/**
 * MFA Status Response Payload
 */
export const mfaStatusResponseSchema = z.object({
  mfa_enabled: z.boolean(),
  enrollment_pending: z.boolean(),
  pending_expires_at: z.string().nullable().optional(),
  unused_recovery_codes_count: z.number().int().nonnegative(),
});

export type MfaStatusResponse = z.infer<typeof mfaStatusResponseSchema>;

/**
 * MFA Enrollment Initiation Request Payload
 */
export const mfaEnrollInputSchema = z.object({
  password: z.string().min(1, 'Password is required to initiate MFA enrollment'),
});

export type MfaEnrollInput = z.infer<typeof mfaEnrollInputSchema>;

/**
 * MFA Enrollment Initiation Response Payload
 */
export const mfaEnrollResponseSchema = z.object({
  provisioning_uri: z.string(),
  qr_data_url: z.string(),
  expires_at: z.string(),
});

export type MfaEnrollResponse = z.infer<typeof mfaEnrollResponseSchema>;

/**
 * MFA Enrollment Confirmation Request Payload
 */
export const mfaConfirmInputSchema = z.object({
  totp_code: z.string().regex(/^\d{6}$/, 'TOTP code must be exactly 6 decimal digits'),
});

export type MfaConfirmInput = z.infer<typeof mfaConfirmInputSchema>;

/**
 * MFA Enrollment Confirmation Response Payload
 */
export const mfaConfirmResponseSchema = z.object({
  recovery_codes: z.array(z.string()).length(8),
  message: z.string(),
});

export type MfaConfirmResponse = z.infer<typeof mfaConfirmResponseSchema>;

/**
 * MFA Login Challenge Response (returned during login when MFA is required)
 */
export const mfaLoginChallengeResponseSchema = z.object({
  mfa_required: z.literal(true),
  challenge_token: z.string(),
  expires_at: z.string(),
});

export type MfaLoginChallengeResponse = z.infer<typeof mfaLoginChallengeResponseSchema>;

/**
 * MFA Challenge Verification Request (TOTP)
 */
export const mfaVerifyInputSchema = z.object({
  challenge_token: z.string().min(1, 'Challenge token is required'),
  totp_code: z.string().regex(/^\d{6}$/, 'TOTP code must be exactly 6 decimal digits'),
});

export type MfaVerifyInput = z.infer<typeof mfaVerifyInputSchema>;

/**
 * MFA Challenge Recovery Request (Crockford Base32 Recovery Code)
 */
export const mfaRecoverInputSchema = z.object({
  challenge_token: z.string().min(1, 'Challenge token is required'),
  recovery_code: z.string().min(1, 'Recovery code is required'),
});

export type MfaRecoverInput = z.infer<typeof mfaRecoverInputSchema>;

/**
 * MFA Disable Request Payload
 */
export const mfaDisableInputSchema = z.object({
  password: z.string().min(1, 'Current password is required to disable MFA'),
  totp_code: z.string().regex(/^\d{6}$/, 'Current TOTP code is required to disable MFA'),
});

export type MfaDisableInput = z.infer<typeof mfaDisableInputSchema>;

/**
 * MFA Authenticator Replacement Request Payload
 */
export const mfaReplaceInputSchema = z
  .object({
    password: z.string().min(1, 'Current password is required to replace authenticator'),
    current_totp_code: z
      .string()
      .regex(/^\d{6}$/, 'Current TOTP code must be exactly 6 digits')
      .optional(),
    recovery_code: z.string().optional(),
  })
  .refine(data => Boolean(data.current_totp_code || data.recovery_code), {
    message: 'Either current_totp_code or recovery_code must be provided for step-up verification',
    path: ['current_totp_code'],
  });

export type MfaReplaceInput = z.infer<typeof mfaReplaceInputSchema>;

/**
 * MFA Recovery Codes Regeneration Request Payload
 */
export const mfaRegenerateRecoveryInputSchema = z.object({
  password: z.string().min(1, 'Current password is required to regenerate recovery codes'),
  totp_code: z
    .string()
    .regex(/^\d{6}$/, 'Current TOTP code is required to regenerate recovery codes'),
});

export type MfaRegenerateRecoveryInput = z.infer<typeof mfaRegenerateRecoveryInputSchema>;

/**
 * MFA Recovery Codes Regeneration Response Payload
 */
export const mfaRegenerateRecoveryResponseSchema = z.object({
  recovery_codes: z.array(z.string()).length(8),
  message: z.string(),
});

export type MfaRegenerateRecoveryResponse = z.infer<typeof mfaRegenerateRecoveryResponseSchema>;
