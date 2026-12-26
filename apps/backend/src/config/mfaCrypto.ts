import crypto from 'crypto';
import argon2 from 'argon2';
import QRCode from 'qrcode';
import { generateURI } from 'otplib';
import { env } from './env.js';
import { AppError } from '../middleware/errorHandler.js';

// Canonical RFC 4648 Base32 Alphabet for TOTP Secrets (A-Z, 2-7)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// Canonical Crockford Base32 Alphabet for Recovery Codes (32 symbols, excluding I, L, O, U)
export const CROCKFORD_BASE32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Encodes an arbitrary Buffer into an unpadded RFC 4648 Base32 string
 */
export function encodeBase32(buffer: Buffer): string {
  let bits = '';
  for (const byte of buffer) {
    bits += byte.toString(2).padStart(8, '0');
  }
  let encoded = '';
  for (let i = 0; i < bits.length; i += 5) {
    const chunk = bits.substring(i, i + 5);
    if (chunk.length < 5) {
      encoded += BASE32_ALPHABET[parseInt(chunk.padEnd(5, '0'), 2)];
    } else {
      encoded += BASE32_ALPHABET[parseInt(chunk, 2)];
    }
  }
  return encoded;
}

/**
 * Decodes an RFC 4648 Base32 string into a Buffer
 */
export function decodeBase32(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s=-]/g, '');
  let bits = '';
  for (const char of cleaned) {
    const val = BASE32_ALPHABET.indexOf(char);
    if (val === -1) {
      throw new Error(`Invalid Base32 character: ${char}`);
    }
    bits += val.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.substring(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

/**
 * Encodes exactly 10 bytes (80 bits) into 16 Crockford Base32 characters
 */
export function encodeCrockfordBase32_80bit(buffer: Buffer): string {
  if (buffer.length !== 10) {
    throw new Error(
      `Expected exactly 10 bytes (80 bits) for Crockford encoding, received ${buffer.length}`
    );
  }
  let bits = '';
  for (const byte of buffer) {
    bits += byte.toString(2).padStart(8, '0');
  }
  let encoded = '';
  for (let i = 0; i < bits.length; i += 5) {
    const chunk = bits.substring(i, i + 5);
    const val = parseInt(chunk, 2);
    encoded += CROCKFORD_BASE32_ALPHABET[val];
  }
  return encoded;
}

// TOTP generation and verification (RFC 6238)

export interface TotpEnrollmentSecret {
  secret: string;
  uri: string;
  qrDataUrl: string;
}

/**
 * Generates a fresh 20-byte (160-bit) TOTP secret, otpauth provisioning URI, and QR code data URL.
 */
export async function generateTotpEnrollment(email: string): Promise<TotpEnrollmentSecret> {
  const secretBytes = crypto.randomBytes(20);
  const secret = encodeBase32(secretBytes);
  const uri = generateURI({
    issuer: 'SafeExam',
    label: email.trim().toLowerCase(),
    secret,
  });
  const qrDataUrl = await QRCode.toDataURL(uri, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 256,
  });

  return { secret, uri, qrDataUrl };
}

/**
 * Computes a standard 6-digit TOTP token for a given Base32 secret at a specific time-step counter.
 */
export function computeTotpAtStep(secret: string, timeStep: number): string {
  const secretBuf = decodeBase32(secret);
  const buf = Buffer.alloc(8);
  buf.writeBigInt64BE(BigInt(timeStep));
  const hmac = crypto.createHmac('sha1', secretBuf).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000;
  return binary.toString().padStart(6, '0');
}

/**
 * Verifies a 6-digit TOTP code against a secret with allowed ±1 drift window.
 * Strictly checks candidate steps in descending order (highest to lowest: S+1, S, S-1)
 * and enforces time-step monotonicity (candidateStep > lastAcceptedStep).
 */
export function verifyTotpWithDrift(
  secret: string,
  userToken: string,
  options?: {
    lastAcceptedStep?: number | bigint | null;
    epochSeconds?: number;
  }
): { valid: boolean; matchedStep?: number } {
  if (!/^\d{6}$/.test(userToken.trim())) {
    return { valid: false };
  }

  const token = userToken.trim();
  const now =
    options?.epochSeconds !== undefined ? options.epochSeconds : Math.floor(Date.now() / 1000);
  const currentStep = Math.floor(now / 30);
  const lastStep = options?.lastAcceptedStep != null ? Number(options.lastAcceptedStep) : null;

  // Candidates in strict descending order: S+1, S, S-1
  const candidateSteps = [currentStep + 1, currentStep, currentStep - 1];

  for (const step of candidateSteps) {
    // Replay protection invariant: step must be strictly greater than last accepted step
    if (lastStep !== null && step <= lastStep) {
      continue;
    }

    const expectedToken = computeTotpAtStep(secret, step);

    // Constant-time comparison
    if (
      token.length === expectedToken.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expectedToken))
    ) {
      return { valid: true, matchedStep: step };
    }
  }

  return { valid: false };
}

// AES-256-GCM envelope encryption at rest

const PRIMARY_KEY_ID = 'k1';

function getEncryptionKeyMap(): Record<string, Buffer> {
  const map: Record<string, Buffer> = {};
  const primaryRaw = env.MFA_ENCRYPTION_KEY_PRIMARY;
  map[PRIMARY_KEY_ID] = Buffer.from(primaryRaw, 'base64url');

  if (env.MFA_ENCRYPTION_KEY_RING && env.MFA_ENCRYPTION_KEY_RING.trim() !== '') {
    const pairs = env.MFA_ENCRYPTION_KEY_RING.split(',')
      .map(p => p.trim())
      .filter(Boolean);
    for (const pair of pairs) {
      const [id, keyStr] = pair.split(':');
      if (id && keyStr) {
        map[id.trim()] = Buffer.from(keyStr.trim(), 'base64url');
      }
    }
  }

  return map;
}

export function buildMfaAad(userId: string, purpose: 'pending' | 'active'): string {
  return `safeexam:mfa:v1:${userId}:${purpose}`;
}

/**
 * Encrypts an MFA secret using AES-256-GCM with versioned ciphertext envelope and account-bound AAD.
 * Format: v1:k1:<iv_base64url>:<tag_base64url>:<ciphertext_base64url>
 */
export function encryptMfaSecret(
  plaintext: string,
  userId: string,
  purpose: 'pending' | 'active'
): string {
  const keys = getEncryptionKeyMap();
  const key = keys[PRIMARY_KEY_ID];
  if (!key || key.length < 32) {
    throw new AppError(
      500,
      'CRYPTO_ERROR',
      'MFA primary encryption key is not properly configured'
    );
  }

  const iv = crypto.randomBytes(12);
  const aad = buildMfaAad(userId, purpose);
  const cipher = crypto.createCipheriv('aes-256-gcm', key.subarray(0, 32), iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));

  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `v1:${PRIMARY_KEY_ID}:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/**
 * Decrypts an MFA secret envelope, verifying key ID, auth tag, and purpose-bound AAD.
 */
export function decryptMfaSecret(
  envelope: string,
  userId: string,
  expectedPurpose: 'pending' | 'active'
): string {
  if (!envelope || typeof envelope !== 'string') {
    throw new AppError(500, 'CRYPTO_ERROR', 'Malformed ciphertext envelope');
  }

  const parts = envelope.split(':');
  if (parts.length !== 5 || parts[0] !== 'v1') {
    throw new AppError(
      500,
      'CRYPTO_ERROR',
      'Invalid ciphertext envelope format or unsupported version'
    );
  }

  const [, keyId, ivStr, tagStr, cipherStr] = parts;
  const keys = getEncryptionKeyMap();
  const key = keys[keyId];
  if (!key) {
    throw new AppError(500, 'CRYPTO_ERROR', `Unknown MFA encryption key identifier: ${keyId}`);
  }

  const iv = Buffer.from(ivStr, 'base64url');
  const tag = Buffer.from(tagStr, 'base64url');
  const ciphertext = Buffer.from(cipherStr, 'base64url');

  if (iv.length !== 12 || tag.length !== 16) {
    throw new AppError(
      500,
      'CRYPTO_ERROR',
      'Invalid cryptographic parameters in ciphertext envelope'
    );
  }

  const aad = buildMfaAad(userId, expectedPurpose);

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key.subarray(0, 32), iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString('utf8');
  } catch {
    throw new AppError(500, 'CRYPTO_ERROR', 'Failed to authenticate or decrypt MFA secret');
  }
}

// Crockford Base32 recovery codes (80 bits entropy)

export interface GeneratedRecoveryCode {
  plaintext: string; // XXXX-XXXX-XXXX-XXXX
  selector: string; // 4 characters
  secretSuffix: string; // 12 characters
  hash: string; // Argon2id hash of secretSuffix
}

/**
 * Generates exactly eight recovery codes with 80 bits of cryptographic entropy each.
 * Format: XXXX-XXXX-XXXX-XXXX
 * - First 4 characters: public selector
 * - Remaining 12 characters: secret portion (Argon2id hashed)
 */
export async function generateRecoveryCodesBatch(): Promise<{
  plaintextCodes: string[];
  hashedCodes: Array<{ selector: string; hash: string }>;
}> {
  const plaintextCodes: string[] = [];
  const hashedCodes: Array<{ selector: string; hash: string }> = [];
  const seenSelectors = new Set<string>();

  while (plaintextCodes.length < 8) {
    const rawBytes = crypto.randomBytes(10); // 80 bits
    const encoded = encodeCrockfordBase32_80bit(rawBytes); // 16 Crockford characters
    const selector = encoded.substring(0, 4);

    // Collision check within batch
    if (seenSelectors.has(selector)) {
      continue;
    }
    seenSelectors.add(selector);

    const secretSuffix = encoded.substring(4, 16);
    const formatted = `${encoded.substring(0, 4)}-${encoded.substring(4, 8)}-${encoded.substring(8, 12)}-${encoded.substring(12, 16)}`;

    // Argon2id hash of the secret portion only
    const hash = await argon2.hash(secretSuffix, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });

    plaintextCodes.push(formatted);
    hashedCodes.push({ selector, hash });
  }

  return { plaintextCodes, hashedCodes };
}

/**
 * Normalizes user-supplied recovery code input:
 * - Upper-cases
 * - Strips whitespace and hyphens
 * - Enforces exactly 16 Crockford Base32 characters (rejects excluded I, L, O, U)
 */
export function normalizeRecoveryCode(
  rawInput: string
): { selector: string; secretSuffix: string } | null {
  if (!rawInput || typeof rawInput !== 'string') {
    return null;
  }

  const cleaned = rawInput.toUpperCase().replace(/[\s-]/g, '');
  if (cleaned.length !== 16) {
    return null;
  }

  // Validate that every character is in canonical Crockford Base32
  for (const c of cleaned) {
    if (CROCKFORD_BASE32_ALPHABET.indexOf(c) === -1) {
      return null;
    }
  }

  return {
    selector: cleaned.substring(0, 4),
    secretSuffix: cleaned.substring(4, 16),
  };
}

/**
 * Verifies candidate recovery code secret suffix against stored Argon2id hash.
 */
export async function verifyRecoveryCodeHash(
  secretSuffix: string,
  storedHash: string
): Promise<boolean> {
  try {
    return await argon2.verify(storedHash, secretSuffix);
  } catch {
    return false;
  }
}

// Opaque challenge tokens

/**
 * Generates an opaque random challenge token: mfa_ch_<random_base64url>
 */
export function generateMfaChallengeToken(): string {
  return `mfa_ch_${crypto.randomBytes(32).toString('base64url')}`;
}

/**
 * Hashes challenge token with SHA-256 for secure database lookup
 */
export function hashMfaChallengeToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}
