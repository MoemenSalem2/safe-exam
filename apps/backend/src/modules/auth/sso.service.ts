import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Role, type SsoConfigResponse } from '@safe-exam/shared';
import { pool, migrationPool } from '../../config/database.js';
import { env } from '../../config/env.js';
import { getRedisClient } from '../../config/redis.js';
import { AppError } from '../../middleware/errorHandler.js';
import { authService } from './auth.service.js';

interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

interface StoredOidcState {
  code_verifier: string;
  nonce: string;
  created_at: number;
}

const STATE_TTL_SECONDS = 300;
const CONSUME_SCRIPT = `
local val = redis.call('GET', KEYS[1])
if val then
  redis.call('DEL', KEYS[1])
end
return val
`;

function sanitizeIp(ip?: string): string {
  if (!ip) return '127.0.0.1';
  const trimmed = ip.trim();
  if (trimmed === '::1' || trimmed === '::ffff:127.0.0.1') return '127.0.0.1';
  const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return isIP(normalized) !== 0 ? normalized : '127.0.0.1';
}

function toBase64UrlSha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('base64url');
}

export class SsoService {
  private discoveryCache: { issuer: string; doc: OidcDiscoveryDocument; cachedAt: number } | null =
    null;
  private jwksCache: {
    uri: string;
    keySet: ReturnType<typeof createRemoteJWKSet>;
  } | null = null;
  private fallbackStates = new Map<string, StoredOidcState>();

  public isEnabled(): boolean {
    return (
      (process.env.OIDC_ENABLED ?? env.OIDC_ENABLED) === 'true' &&
      Boolean((process.env.OIDC_ISSUER_URL ?? env.OIDC_ISSUER_URL).trim()) &&
      Boolean((process.env.OIDC_CLIENT_ID ?? env.OIDC_CLIENT_ID).trim()) &&
      Boolean((process.env.OIDC_REDIRECT_URI ?? env.OIDC_REDIRECT_URI).trim())
    );
  }

  private getConfigValues() {
    return {
      providerName: (process.env.OIDC_PROVIDER_NAME ?? env.OIDC_PROVIDER_NAME).trim(),
      issuerUrl: (process.env.OIDC_ISSUER_URL ?? env.OIDC_ISSUER_URL).trim().replace(/\/+$/, ''),
      clientId: (process.env.OIDC_CLIENT_ID ?? env.OIDC_CLIENT_ID).trim(),
      clientSecret: process.env.OIDC_CLIENT_SECRET ?? env.OIDC_CLIENT_SECRET,
      redirectUri: (process.env.OIDC_REDIRECT_URI ?? env.OIDC_REDIRECT_URI).trim(),
      allowedDomains: (process.env.OIDC_ALLOWED_EMAIL_DOMAINS ?? env.OIDC_ALLOWED_EMAIL_DOMAINS)
        .split(',')
        .map(d => d.trim().toLowerCase())
        .filter(Boolean),
      autoProvision: (process.env.SSO_AUTO_PROVISION ?? env.SSO_AUTO_PROVISION) === 'true',
    };
  }

  public getPublicConfig(): SsoConfigResponse {
    const enabled = this.isEnabled();
    const { providerName } = this.getConfigValues();
    return {
      enabled,
      provider_name: providerName || 'Institutional SSO',
      login_url: enabled ? '/api/v1/auth/sso/login' : null,
    };
  }

  public clearCaches(): void {
    this.discoveryCache = null;
    this.jwksCache = null;
    this.fallbackStates.clear();
  }

  private async getDiscovery(issuerUrl: string): Promise<OidcDiscoveryDocument> {
    if (
      this.discoveryCache &&
      this.discoveryCache.issuer === issuerUrl &&
      Date.now() - this.discoveryCache.cachedAt < 5 * 60 * 1000
    ) {
      return this.discoveryCache.doc;
    }

    const res = await fetch(`${issuerUrl}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new AppError(502, 'SSO_DISCOVERY_FAILED', 'Unable to load OIDC provider metadata.');
    }

    const doc = (await res.json()) as Partial<OidcDiscoveryDocument>;
    if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
      throw new AppError(502, 'SSO_DISCOVERY_INVALID', 'Incomplete OIDC discovery document.');
    }

    const validated: OidcDiscoveryDocument = {
      issuer: doc.issuer,
      authorization_endpoint: doc.authorization_endpoint,
      token_endpoint: doc.token_endpoint,
      jwks_uri: doc.jwks_uri,
    };
    this.discoveryCache = { issuer: issuerUrl, doc: validated, cachedAt: Date.now() };
    return validated;
  }

  private getJwks(jwksUri: string): ReturnType<typeof createRemoteJWKSet> {
    if (!this.jwksCache || this.jwksCache.uri !== jwksUri) {
      this.jwksCache = {
        uri: jwksUri,
        keySet: createRemoteJWKSet(new URL(jwksUri)),
      };
    }
    return this.jwksCache.keySet;
  }

  private async saveState(state: string, payload: StoredOidcState): Promise<void> {
    const key = `sso:state:${state}`;
    try {
      const client = await getRedisClient();
      await client.set(key, JSON.stringify(payload), 'EX', STATE_TTL_SECONDS);
    } catch {
      if (process.env.NODE_ENV === 'test' || env.NODE_ENV === 'test') {
        this.fallbackStates.set(state, payload);
        return;
      }
      throw new AppError(
        503,
        'SSO_STATE_STORE_UNAVAILABLE',
        'SSO authentication state service is currently unavailable.'
      );
    }
  }

  private async consumeState(state: string): Promise<StoredOidcState | null> {
    const key = `sso:state:${state}`;
    try {
      const client = await getRedisClient();
      const raw = (await client.eval(CONSUME_SCRIPT, 1, key)) as string | null;
      if (!raw) {
        return null;
      }
      return JSON.parse(raw) as StoredOidcState;
    } catch {
      if (process.env.NODE_ENV === 'test' || env.NODE_ENV === 'test') {
        const val = this.fallbackStates.get(state) ?? null;
        this.fallbackStates.delete(state);
        if (!val || Date.now() - val.created_at > STATE_TTL_SECONDS * 1000) {
          return null;
        }
        return val;
      }
      throw new AppError(
        503,
        'SSO_STATE_STORE_UNAVAILABLE',
        'SSO authentication state service is currently unavailable.'
      );
    }
  }

  public async initiateLogin(): Promise<string> {
    if (!this.isEnabled()) {
      throw new AppError(503, 'SSO_DISABLED', 'Single Sign-On is not enabled on this deployment.');
    }

    const cfg = this.getConfigValues();
    const discovery = await this.getDiscovery(cfg.issuerUrl);
    const state = crypto.randomBytes(24).toString('base64url');
    const nonce = crypto.randomBytes(24).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = toBase64UrlSha256(codeVerifier);

    await this.saveState(state, {
      code_verifier: codeVerifier,
      nonce,
      created_at: Date.now(),
    });

    const authUrl = new URL(discovery.authorization_endpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', cfg.redirectUri);
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('nonce', nonce);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    return authUrl.toString();
  }

  public async handleCallback(
    params: { code?: string; state?: string; error?: string },
    ipAddress?: string
  ): Promise<{ refresh_token: string; user_id: string }> {
    if (!this.isEnabled()) {
      throw new AppError(503, 'SSO_DISABLED', 'Single Sign-On is not enabled on this deployment.');
    }

    if (params.error) {
      throw new AppError(401, 'SSO_PROVIDER_ERROR', 'Identity provider denied authentication.');
    }

    if (!params.code || !params.state) {
      throw new AppError(400, 'SSO_INVALID_CALLBACK', 'Missing authorization code or state.');
    }

    const storedState = await this.consumeState(params.state);
    if (!storedState) {
      throw new AppError(401, 'SSO_INVALID_STATE', 'Invalid or expired SSO state.');
    }

    const cfg = this.getConfigValues();
    const discovery = await this.getDiscovery(cfg.issuerUrl);

    const tokenBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: cfg.redirectUri,
      client_id: cfg.clientId,
      code_verifier: storedState.code_verifier,
    });
    if (cfg.clientSecret) {
      tokenBody.set('client_secret', cfg.clientSecret);
    }

    const tokenRes = await fetch(discovery.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString(),
      signal: AbortSignal.timeout(5000),
    });

    if (!tokenRes.ok) {
      throw new AppError(401, 'SSO_TOKEN_EXCHANGE_FAILED', 'Failed to exchange SSO code.');
    }

    const tokenData = (await tokenRes.json()) as { id_token?: string };
    if (!tokenData.id_token) {
      throw new AppError(401, 'SSO_ID_TOKEN_MISSING', 'IdP response omitted id_token.');
    }

    let claims: Record<string, unknown>;
    try {
      const verified = await jwtVerify(tokenData.id_token, this.getJwks(discovery.jwks_uri), {
        issuer: discovery.issuer,
        audience: cfg.clientId,
      });
      claims = verified.payload as Record<string, unknown>;
    } catch {
      throw new AppError(401, 'SSO_ID_TOKEN_INVALID', 'Failed to verify SSO ID token.');
    }

    if (claims.nonce !== storedState.nonce) {
      throw new AppError(401, 'SSO_NONCE_MISMATCH', 'SSO ID token nonce mismatch.');
    }

    const subject = typeof claims.sub === 'string' ? claims.sub.trim() : '';
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    const emailVerified = claims.email_verified === true;

    if (!subject || !email || !emailVerified) {
      throw new AppError(
        403,
        'SSO_EMAIL_NOT_VERIFIED',
        'SSO account must provide a verified email address.'
      );
    }

    const emailDomain = email.split('@')[1]?.toLowerCase() || '';
    if (cfg.allowedDomains.length > 0 && !cfg.allowedDomains.includes(emailDomain)) {
      throw new AppError(
        403,
        'SSO_DOMAIN_NOT_ALLOWED',
        'Your email domain is not permitted for SSO sign-in.'
      );
    }

    const providerKey = cfg.providerName.toLowerCase().replace(/[^a-z0-9_-]/g, '_') || 'oidc';
    const safeIp = sanitizeIp(ipAddress);

    const existingIdentity = await pool.query<{ user_id: string; is_active: boolean }>(
      `
      SELECT si.user_id, u.is_active
      FROM sso_identities si
      JOIN users u ON u.id = si.user_id
      WHERE si.provider = $1 AND si.subject = $2;
    `,
      [providerKey, subject]
    );

    let userId: string;

    if (existingIdentity.rows.length > 0) {
      if (!existingIdentity.rows[0].is_active) {
        throw new AppError(403, 'ACCOUNT_DEACTIVATED', 'Account is inactive or disabled.');
      }
      userId = existingIdentity.rows[0].user_id;
      await pool.query(
        `UPDATE sso_identities SET last_login_at = NOW(), email = $3 WHERE provider = $1 AND subject = $2;`,
        [providerKey, subject, email]
      );
    } else {
      const existingUser = await pool.query<{ id: string; is_active: boolean }>(
        `SELECT id, is_active FROM users WHERE LOWER(email) = LOWER($1);`,
        [email]
      );

      if (existingUser.rows.length > 0) {
        if (!existingUser.rows[0].is_active) {
          throw new AppError(403, 'ACCOUNT_DEACTIVATED', 'Account is inactive or disabled.');
        }
        userId = existingUser.rows[0].id;
        await pool.query(
          `
          INSERT INTO sso_identities (user_id, provider, subject, email, last_login_at)
          VALUES ($1, $2, $3, $4, NOW())
          ON CONFLICT (provider, subject) DO UPDATE SET last_login_at = NOW();
        `,
          [userId, providerKey, subject, email]
        );
      } else if (cfg.autoProvision) {
        const firstName =
          typeof claims.given_name === 'string' && claims.given_name.trim()
            ? claims.given_name.trim().slice(0, 100)
            : 'SSO';
        const lastName =
          typeof claims.family_name === 'string' && claims.family_name.trim()
            ? claims.family_name.trim().slice(0, 100)
            : 'Student';
        const randomPassword = crypto.randomBytes(32).toString('base64url');
        const passwordHash = await authService.hashPassword(randomPassword);

        const privClient = await migrationPool.connect();
        try {
          await privClient.query('BEGIN');
          const inserted = await privClient.query<{ id: string }>(
            `
            INSERT INTO users (email, password_hash, first_name, last_name, is_active)
            VALUES ($1, $2, $3, $4, TRUE)
            RETURNING id;
          `,
            [email, passwordHash, firstName, lastName]
          );
          userId = inserted.rows[0].id;
          // Auto-provisioned SSO identities receive STUDENT only, never privileged roles.
          await privClient.query('SELECT assign_student_role($1);', [userId]);
          await privClient.query(
            `
            INSERT INTO sso_identities (user_id, provider, subject, email, last_login_at)
            VALUES ($1, $2, $3, $4, NOW());
          `,
            [userId, providerKey, subject, email]
          );
          await privClient.query('COMMIT');
        } catch (err) {
          await privClient.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          privClient.release();
        }
      } else {
        throw new AppError(
          403,
          'SSO_ACCOUNT_NOT_PROVISIONED',
          'No SafeExam account matches this SSO identity. Contact your administrator.'
        );
      }
    }

    const rawRefreshToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
    const familyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await pool.query(
      `
      INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
      VALUES ($1, $2, $3, $4);
    `,
      [userId, tokenHash, familyId, expiresAt]
    );

    await pool
      .query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'USER', $2, 'UPDATE', $3::jsonb, $4::inet);
      `,
        [
          userId,
          userId,
          JSON.stringify({
            event: 'SSO_LOGIN_SUCCEEDED',
            provider: providerKey,
            role_ceiling: Role.STUDENT,
          }),
          safeIp,
        ]
      )
      .catch(err => {
        // eslint-disable-next-line no-console
        console.error('Failed to persist SSO login audit:', err);
      });

    return { refresh_token: rawRefreshToken, user_id: userId };
  }
}

export const ssoService = new SsoService();
