/**
 * Minimal OIDC client for Telegram Login (https://oauth.telegram.org).
 *
 * Official requirements (core.telegram.org/bots/telegram-login):
 *  - endpoints from https://oauth.telegram.org/.well-known/openid-configuration
 *  - token exchange REQUIRES HTTP Basic with client_id:client_secret; PKCE is
 *    supported but does not replace client auth
 *  - aud === BotFather-issued Client ID; iss === https://oauth.telegram.org
 *  - `openid` scope is required; `profile` yields id/name/username claims;
 *    `telegram:bot_access` lets the bot DM the user after login
 *  - ID-token `sub` is NOT the Bot API user id — the numeric `id` claim is
 *
 * Signature verification uses node:crypto with keys fetched only from the
 * pinned JWKS URI of the configured issuer (no caller-supplied endpoints).
 */

import { createPublicKey, createHash, verify as cryptoVerify, type JsonWebKey } from 'node:crypto';

/** JWK shape we consume from the pinned Telegram JWKS endpoint. */
export interface JwkKey {
  kty: string;
  kid?: string;
  n?: string;
  e?: string;
  x?: string;
  y?: string;
  crv?: string;
  alg?: string;
  use?: string;
  [k: string]: unknown;
}

export interface OidcConfig {
  /** BotFather-issued numeric client id (NOT the bot token). */
  clientId: string;
  clientSecret: string;
  /** Must end with /oidc/callback on this relay's public URL. */
  redirectUri: string;
  authorizeEndpoint?: string; // default https://oauth.telegram.org/auth
  tokenEndpoint?: string; // default https://oauth.telegram.org/token
  jwksUri?: string; // default https://oauth.telegram.org/.well-known/jwks.json
  issuer?: string; // default https://oauth.telegram.org
  /** False while the owner hasn't configured OIDC yet — /go 503s honestly. */
  enabled?: boolean;
}

const DEFAULT_AUTHORIZE = 'https://oauth.telegram.org/auth';
const DEFAULT_TOKEN = 'https://oauth.telegram.org/token';
const DEFAULT_JWKS = 'https://oauth.telegram.org/.well-known/jwks.json';
const DEFAULT_ISSUER = 'https://oauth.telegram.org';
const DEFAULT_SCOPES = ['openid', 'profile', 'telegram:bot_access'];

export const pkceChallenge = (verifier: string): string =>
  createHash('sha256').update(verifier, 'ascii').digest('base64url');

export interface AuthorizeParams {
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface TelegramIdentity {
  telegramUserId: string;
  name: string | null;
  username: string | null;
  /** Whitelisted non-sensitive claims for diagnostics. */
  raw: { sub: string; id: string; name?: string; preferred_username?: string };
}

export class OidcError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'OidcError';
  }
}

export class OidcClient {
  readonly authorizeEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly issuer: string;
  readonly enabled: boolean;
  private jwks: { keys: JwkKey[] } | null = null;
  private jwksAt = 0;
  private jwksRefreshing: Promise<void> | null = null;

  constructor(
    private cfg: OidcConfig,
    private fetchImpl: typeof fetch = fetch,
    private now: () => number = Date.now,
  ) {
    this.authorizeEndpoint = cfg.authorizeEndpoint ?? DEFAULT_AUTHORIZE;
    this.tokenEndpoint = cfg.tokenEndpoint ?? DEFAULT_TOKEN;
    this.jwksUri = cfg.jwksUri ?? DEFAULT_JWKS;
    this.issuer = cfg.issuer ?? DEFAULT_ISSUER;
    this.enabled = cfg.enabled ?? true;
  }

  authorizeUrl(p: AuthorizeParams): string {
    const u = new URL(this.authorizeEndpoint);
    u.searchParams.set('client_id', this.cfg.clientId);
    u.searchParams.set('redirect_uri', this.cfg.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', DEFAULT_SCOPES.join(' '));
    u.searchParams.set('state', p.state);
    u.searchParams.set('nonce', p.nonce);
    u.searchParams.set('code_challenge', pkceChallenge(p.codeVerifier));
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  }

  /** Exchange authorization code → validated Telegram identity. */
  async exchange(
    code: string,
    codeVerifier: string,
    expectedNonce: string,
  ): Promise<TelegramIdentity> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.cfg.redirectUri,
      code_verifier: codeVerifier,
    });
    const basic = Buffer.from(
      `${encodeURIComponent(this.cfg.clientId)}:${encodeURIComponent(this.cfg.clientSecret)}`,
    ).toString('base64');
    let res: Response;
    try {
      res = await this.fetchImpl(this.tokenEndpoint, {
        method: 'POST',
        headers: {
          authorization: `Basic ${basic}`,
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new OidcError('upstream_unavailable', `token endpoint unreachable: ${String(e)}`);
    }
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !json) {
      const err =
        typeof json?.error === 'string' ? json.error : `http_${res.status}`;
      throw new OidcError('token_exchange_failed', `token exchange failed: ${err}`);
    }
    const idToken = json.id_token;
    if (typeof idToken !== 'string') throw new OidcError('token_exchange_failed', 'no id_token');
    return this.validateIdToken(idToken, expectedNonce);
  }

  /** Full JWT validation: signature via JWKS, iss/aud/exp/iat/nonce, id claim. */
  async validateIdToken(
    token: string,
    expectedNonce: string,
  ): Promise<TelegramIdentity> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new OidcError('id_token_malformed', 'not a JWT');
    const [h, p, s] = parts as [string, string, string];
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    } catch {
      throw new OidcError('id_token_malformed', 'bad JSON in JWT');
    }
    const alg = String(header.alg ?? '');
    if (alg !== 'RS256' && alg !== 'ES256' && alg !== 'EdDSA')
      throw new OidcError('id_token_alg', `unexpected alg ${alg}`);
    const kid = typeof header.kid === 'string' ? header.kid : null;
    if (!kid) throw new OidcError('id_token_alg', 'missing kid');
    const key = await this.keyFor(kid);
    if (!key) throw new OidcError('id_token_alg', 'unknown kid');
    const verified = cryptoVerify(
      alg === 'RS256' ? 'RSA-SHA256' : null,
      Buffer.from(`${h}.${p}`, 'ascii'),
      key,
      Buffer.from(s, 'base64url'),
    );
    if (!verified) throw new OidcError('id_token_signature', 'signature mismatch');

    const nowSec = Math.floor(this.now() / 1000);
    if (claims.iss !== this.issuer) throw new OidcError('id_token_iss', 'bad issuer');
    const aud = claims.aud;
    const audOk = Array.isArray(aud)
      ? aud.map(String).includes(this.cfg.clientId)
      : String(aud) === this.cfg.clientId;
    if (!audOk) throw new OidcError('id_token_aud', 'audience mismatch');
    const exp = Number(claims.exp);
    if (!Number.isFinite(exp) || exp <= nowSec) throw new OidcError('id_token_exp', 'expired');
    const iat = Number(claims.iat);
    if (Number.isFinite(iat) && iat > nowSec + 60) throw new OidcError('id_token_iat', 'future iat');
    if (expectedNonce && claims.nonce !== expectedNonce)
      throw new OidcError('id_token_nonce', 'nonce mismatch');

    const id = claims.id;
    const userId =
      typeof id === 'number' && Number.isSafeInteger(id) && id > 0
        ? String(id)
        : typeof id === 'string' && /^\d+$/.test(id)
          ? id
          : null;
    if (!userId) throw new OidcError('id_token_claims', 'missing numeric id claim');
    return {
      telegramUserId: userId,
      name: typeof claims.name === 'string' ? claims.name.slice(0, 80) : null,
      username:
        typeof claims.preferred_username === 'string'
          ? claims.preferred_username.slice(0, 80)
          : null,
      raw: {
        sub: String(claims.sub ?? ''),
        id: userId,
        name: typeof claims.name === 'string' ? claims.name : undefined,
        preferred_username:
          typeof claims.preferred_username === 'string' ? claims.preferred_username : undefined,
      },
    };
  }

  /** Kid lookup with one bounded JWKS refresh; refuses unknown kids. */
  private async keyFor(kid: string) {
    let key = this.jwks?.keys.find(k => k.kid === kid);
    if (key) return createPublicKey({ key: key as unknown as JsonWebKey, format: 'jwk' });
    await this.refreshJwks();
    key = this.jwks?.keys.find(k => k.kid === kid);
    return key ? createPublicKey({ key: key as unknown as JsonWebKey, format: 'jwk' }) : null;
  }

  private async refreshJwks(): Promise<void> {
    if (this.jwks && this.now() - this.jwksAt < 60_000) return; // ≥1 min between fetches
    this.jwksRefreshing ??= (async () => {
      try {
        const res = await this.fetchImpl(this.jwksUri, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return;
        const body = (await res.json()) as { keys?: JwkKey[] };
        if (Array.isArray(body.keys)) {
          this.jwks = { keys: body.keys.slice(0, 20) };
          this.jwksAt = this.now();
        }
      } catch {
        // transient — validation will fail closed (unknown kid)
      } finally {
        this.jwksRefreshing = null;
      }
    })();
    return this.jwksRefreshing;
  }
}
