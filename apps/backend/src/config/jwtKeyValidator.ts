/**
 * Cryptographic JWT Secret Key Validator:
 * Validates that production HS256 signing keys are canonical, unpadded base64url-encoded
 * strings providing at least 256 bits (32 bytes) of cryptographic key material.
 *
 * For HS256 in Production:
 * - Format: Canonical base64url string matching RFC 4648 Section 5 (/^[A-Za-z0-9_-]+$/).
 * - Minimum decoded key material: >= 32 bytes (256 bits).
 * - Rejects non-canonical encoding (e.g. non-zero padding bits, trailing padding '=').
 * - Rejects malformed characters, standard base64 ('+', '/'), whitespace, and passphrases.
 * - Rejects default development placeholders.
 * - Never logs or reveals secret values in errors or validation results.
 *
 * Key generation command:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
 *
 * For Non-Production (Development / Test):
 * - Requires at least 32 characters to prevent accidental trivial secrets.
 */
export function validateJwtSecretStrength(
  secret: unknown,
  isProduction: boolean
): { valid: boolean; reason?: string } {
  if (!secret || typeof secret !== 'string' || secret.trim() === '') {
    return { valid: false, reason: 'JWT signing key is missing or empty' };
  }

  // Non-production environments allow standard development keys (>= 32 chars)
  if (!isProduction) {
    if (secret.length < 32) {
      return {
        valid: false,
        reason: 'Development signing key must be at least 32 characters long',
      };
    }
    return { valid: true };
  }

  // Production Environment Hardening
  const disallowedPlaceholders = [
    'development_access_secret_key_minimum_32_characters_long',
    'development_refresh_secret_key_minimum_32_characters_long',
    'secret',
    'changeme',
    'password',
  ];

  if (disallowedPlaceholders.includes(secret.toLowerCase())) {
    return { valid: false, reason: 'Default development placeholder is prohibited in production' };
  }

  // Strict unpadded base64url character set (RFC 4648 Section 5)
  if (!/^[A-Za-z0-9_-]+$/.test(secret)) {
    return {
      valid: false,
      reason:
        'Production signing key must be a valid, unpadded base64url string (matching /^[A-Za-z0-9_-]+$/)',
    };
  }

  const decoded = Buffer.from(secret, 'base64url');

  // Minimum 32 bytes (256 bits) of key material for HS256
  if (decoded.length < 32) {
    return {
      valid: false,
      reason: `Production signing key provides only ${decoded.length} bytes (${decoded.length * 8} bits). Minimum required is 32 bytes (256 bits).`,
    };
  }

  // Reject non-canonical bit padding in the final base64url quantum
  if (decoded.toString('base64url') !== secret) {
    return {
      valid: false,
      reason: 'Production signing key is not canonically encoded base64url',
    };
  }

  return { valid: true };
}

/**
 * Validates that production MFA AES-256-GCM encryption keys are canonical,
 * unpadded base64url-encoded strings providing at least 256 bits (32 bytes) of key material.
 *
 * Generation command:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
 */
export function validateMfaEncryptionKey(
  key: unknown,
  isProduction: boolean
): { valid: boolean; reason?: string } {
  if (!key || typeof key !== 'string' || key.trim() === '') {
    return { valid: false, reason: 'MFA encryption key is missing or empty' };
  }

  if (!isProduction) {
    if (key.length < 32) {
      return {
        valid: false,
        reason: 'Development MFA encryption key must be at least 32 characters long',
      };
    }
    return { valid: true };
  }

  const disallowedPlaceholders = [
    'development_mfa_encryption_key_primary_32bytes_canonical',
    'development_access_secret_key_minimum_32_characters_long',
    'secret',
    'changeme',
    'password',
  ];

  if (disallowedPlaceholders.includes(key.toLowerCase())) {
    return {
      valid: false,
      reason: 'Default development MFA key placeholder is prohibited in production',
    };
  }

  if (!/^[A-Za-z0-9_-]+$/.test(key)) {
    return {
      valid: false,
      reason:
        'Production MFA encryption key must be a valid, unpadded base64url string (matching /^[A-Za-z0-9_-]+$/)',
    };
  }

  const decoded = Buffer.from(key, 'base64url');

  if (decoded.length < 32) {
    return {
      valid: false,
      reason: `Production MFA encryption key provides only ${decoded.length} bytes. Minimum required is 32 bytes (256 bits).`,
    };
  }

  if (decoded.toString('base64url') !== key) {
    return {
      valid: false,
      reason: 'Production MFA encryption key is not canonically encoded base64url',
    };
  }

  return { valid: true };
}
