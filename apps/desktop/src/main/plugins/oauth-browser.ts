// Authorization-code + PKCE loopback connect for plugin connectors
// (RFC 8252 native-app flow + RFC 7636 PKCE, main process).
//
// Official desktop sign-in only:
// - endpoints/scope are compile-time PLUGIN_BROWSER_FLOWS constants
// - the OAuth client id resolves from product-owner env vars, then the
//   DEV-configured client id — never embedded in the product, never a
//   customer field
// - the system browser opens the provider's own authorization page; a
//   temporary loopback listener (127.0.0.1/localhost only) receives the
//   one-time code. Cryptographic state + PKCE S256 + callback timeout +
//   clean listener shutdown are enforced here.
// - acquired credentials land through PluginStore.storeGrant → OS vault,
//   and Connected still requires the verified identity probe.

import { createServer, type Server } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import {
  PLUGIN_BROWSER_FLOWS,
  type PluginBrowserFlowSpec,
  type PluginConnectInfo,
  type PluginConnectorId,
} from '@muse-code-desktop/shared-contracts';
import { oauthErrorCode } from './oauth-errors.js';
import type { GrantTokenMeta } from './oauth.js';

const CALLBACK_TIMEOUT_MS = 10 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 15_000;

class ExchangeFailure extends Error {}

interface BrowserSession {
  server: Server;
  state: string;
  codeVerifier: string;
  authorizeUrl: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  controller: AbortController;
  done: boolean;
}

export interface BrowserFlowDeps {
  readonly fetchImpl: typeof fetch;
  /** Opens the authorize URL in the system browser (host-validated). */
  readonly openBrowser?: (url: string) => void | Promise<void>;
  /** Resolves the DEV-configured OAuth client id (public identifier). */
  readonly clientIdOf: (id: PluginConnectorId) => Promise<string | null>;
  /** Resolves the DEV-configured OAuth client secret from the encrypted
   * vault (Desktop clients are also issued one; some providers demand it
   * at exchange even with PKCE). Env var takes precedence. */
  readonly clientSecretOf?: (id: PluginConnectorId) => Promise<string | null>;
  /** Commits the acquired credential through the normal vault+probe path. */
  readonly onToken: (
    id: PluginConnectorId,
    token: string,
    meta?: GrantTokenMeta,
  ) => Promise<void>;
  readonly emit: () => void;
  readonly env?: NodeJS.ProcessEnv;
  /** Test hook: total callback wait (default 10 min). */
  readonly callbackTimeoutMs?: number;
}

function publicInfo(
  state: PluginConnectInfo['state'],
  s?: Partial<BrowserSession> & { error?: string },
): PluginConnectInfo {
  return {
    state,
    mode: 'browser',
    ...(s?.authorizeUrl !== undefined ? { authorizeUrl: s.authorizeUrl } : {}),
    ...(s?.expiresAt !== undefined ? { expiresAt: s.expiresAt } : {}),
    ...(s?.error !== undefined ? { error: s.error } : {}),
  };
}

function b64url(buf: Buffer): string {
  return buf.toString('base64url');
}

/** Success page shown in the browser after the provider redirects back. */
const DONE_PAGE =
  '<!doctype html><meta charset="utf-8"><title>MuxCode</title>' +
  '<body style="font-family:system-ui;padding:48px;text-align:center">' +
  '<h2>MuxCode connector authorized</h2>' +
  '<p>You can close this tab and return to MuxCode.</p></body>';
const FAIL_PAGE =
  '<!doctype html><meta charset="utf-8"><title>MuxCode</title>' +
  '<body style="font-family:system-ui;padding:48px;text-align:center">' +
  '<h2>Sign-in did not complete</h2>' +
  '<p>Return to MuxCode and try again.</p></body>';

async function listen(
  host: string,
  ports: readonly number[],
): Promise<Server | null> {
  for (const port of ports) {
    const server = createServer();
    const ok = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      // Keep the provider's declared redirect host in its URI, but bind only
      // the numeric loopback interface, independent of local DNS/hosts rules.
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (ok) return server;
    try {
      server.close();
    } catch {
      /* best effort */
    }
  }
  return null;
}

export class BrowserFlowManager {
  private readonly sessions = new Map<PluginConnectorId, BrowserSession>();
  private readonly failures = new Map<PluginConnectorId, string>();

  constructor(private readonly deps: BrowserFlowDeps) {}

  info(connectorId: PluginConnectorId): PluginConnectInfo {
    const spec = PLUGIN_BROWSER_FLOWS[connectorId];
    if (spec === undefined) return { state: 'idle' };
    const session = this.sessions.get(connectorId);
    if (session !== undefined && !session.done)
      return publicInfo('awaiting-user', session);
    const failure = this.failures.get(connectorId);
    if (failure !== undefined)
      return publicInfo('failed', { error: failure });
    return { state: 'idle', mode: 'browser' };
  }

  async cancel(connectorId: PluginConnectorId): Promise<void> {
    const session = this.sessions.get(connectorId);
    if (session === undefined) return;
    session.done = true;
    session.controller.abort();
    clearTimeout(session.timer);
    try {
      session.server.close();
    } catch {
      /* already closed */
    }
    this.sessions.delete(connectorId);
    this.deps.emit();
  }

  /** Product registration resolution: env vars in spec order, then the
   * DEV-configured client id. Nothing is embedded in the product. */
  private async clientId(
    connectorId: PluginConnectorId,
    spec: PluginBrowserFlowSpec,
  ): Promise<string | null> {
    const env = this.deps.env ?? process.env;
    for (const envName of spec.clientIdEnvs) {
      const v = env[envName];
      if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    const configured = await this.deps.clientIdOf(connectorId);
    return configured !== null && configured.trim() !== ''
      ? configured.trim()
      : null;
  }

  /** Env var first, then the DEV-configured secret in the encrypted vault.
   * Only flows that declare clientSecretEnv may carry a secret. */
  private async clientSecret(
    connectorId: PluginConnectorId,
    spec: PluginBrowserFlowSpec,
  ): Promise<string | null> {
    if (spec.clientSecretEnv === undefined) return null;
    const env = this.deps.env ?? process.env;
    const v = env[spec.clientSecretEnv];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
    const configured = await this.deps.clientSecretOf?.(connectorId);
    return configured !== null && configured !== undefined && configured.trim() !== ''
      ? configured.trim()
      : null;
  }

  async start(connectorId: PluginConnectorId): Promise<PluginConnectInfo> {
    const spec = PLUGIN_BROWSER_FLOWS[connectorId];
    if (spec === undefined) throw new Error('PLUGIN_NO_BROWSER_FLOW');
    const existing = this.sessions.get(connectorId);
    if (existing !== undefined && !existing.done)
      return publicInfo('awaiting-user', existing);
    this.failures.delete(connectorId);
    const clientId = await this.clientId(connectorId, spec);
    if (clientId === null) throw new Error('PLUGIN_NEEDS_APP_REGISTRATION');

    // Loopback listener: only 127.0.0.1 / localhost, declared fixed ports
    // (exact-match providers) or an ephemeral free port.
    const server = await listen(
      spec.redirectHost,
      spec.redirectPorts ?? [0],
    );
    if (server === null) {
      this.failures.set(connectorId, 'PLUGIN_BROWSER_PORTS_BUSY');
      throw new Error('PLUGIN_BROWSER_PORTS_BUSY');
    }
    const address = server.address();
    const port =
      typeof address === 'object' && address !== null ? address.port : null;
    if (port === null) {
      try {
        server.close();
      } catch {
        /* closed */
      }
      throw new Error('PLUGIN_BROWSER_PORTS_BUSY');
    }
    const redirectUri = `http://${spec.redirectHost}:${port}${spec.callbackPath}`;
    const state = b64url(randomBytes(24));
    const codeVerifier = b64url(randomBytes(32));
    const challenge = createHash('sha256').update(codeVerifier).digest('base64url');

    const url = new URL(spec.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', spec.scope);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    for (const [k, v] of Object.entries(spec.extraAuthorize ?? {}))
      url.searchParams.set(k, v);
    const authorizeUrl = url.toString();
    // Defense-in-depth: the browser target must be the provider's declared
    // authorization host, https-only, no credentials in the URL.
    if (
      url.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      !spec.authorizeHosts.includes(url.hostname.toLowerCase())
    ) {
      try {
        server.close();
      } catch {
        /* closed */
      }
      throw new Error('PLUGIN_BROWSER_URL_DENIED');
    }

    const controller = new AbortController();
    const session: BrowserSession = {
      server,
      state,
      codeVerifier,
      authorizeUrl,
      expiresAt: Date.now() + (this.deps.callbackTimeoutMs ?? CALLBACK_TIMEOUT_MS),
      timer: setTimeout(() => {
        void this.finish(connectorId, session, 'failed', 'PLUGIN_BROWSER_EXPIRED');
      }, this.deps.callbackTimeoutMs ?? CALLBACK_TIMEOUT_MS),
      controller,
      done: false,
    };
    server.on('request', (req, res) => {
      void this.onRequest(connectorId, session, clientId, redirectUri, req.url ?? '', res);
    });
    this.sessions.set(connectorId, session);
    try {
      await this.deps.openBrowser?.(authorizeUrl);
    } catch {
      /* opening is best-effort; the card can re-open the URL */
    }
    this.deps.emit();
    return publicInfo('awaiting-user', session);
  }

  private async finish(
    connectorId: PluginConnectorId,
    session: BrowserSession,
    state: 'connected' | 'failed' | 'cancelled',
    error?: string,
  ): Promise<void> {
    if (session.done || this.sessions.get(connectorId) !== session) return;
    session.done = true;
    session.controller.abort();
    clearTimeout(session.timer);
    try {
      session.server.close();
    } catch {
      /* already closed */
    }
    this.sessions.delete(connectorId);
    if (state === 'failed' && error !== undefined)
      this.failures.set(connectorId, error);
    this.deps.emit();
  }

  private async onRequest(
    connectorId: PluginConnectorId,
    session: BrowserSession,
    clientId: string,
    redirectUri: string,
    rawUrl: string,
    res: import('node:http').ServerResponse,
  ): Promise<void> {
    const spec = PLUGIN_BROWSER_FLOWS[connectorId];
    if (spec === undefined || session.done) {
      res.writeHead(410).end(FAIL_PAGE);
      return;
    }
    let url: URL;
    try {
      url = new URL(rawUrl, 'http://localhost');
    } catch {
      res.writeHead(400).end(FAIL_PAGE);
      return;
    }
    if (url.pathname !== spec.callbackPath) {
      res.writeHead(404).end(FAIL_PAGE);
      return;
    }
    // One-time code + state must match the session that opened the browser.
    const code = url.searchParams.get('code') ?? '';
    const state = url.searchParams.get('state') ?? '';
    const error = url.searchParams.get('error') ?? '';
    if (state !== session.state) {
      res.writeHead(400, { 'Content-Type': 'text/html' }).end(FAIL_PAGE);
      return;
    }
    if (error !== '') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(FAIL_PAGE);
      await this.finish(
        connectorId,
        session,
        'failed',
        'PLUGIN_BROWSER_' +
          oauthErrorCode(error).toUpperCase(),
      );
      return;
    }
    if (code === '') {
      res.writeHead(400, { 'Content-Type': 'text/html' }).end(FAIL_PAGE);
      return;
    }
    // Success page only after the code exchange + grant persistence succeed —
    // showing DONE before the exchange would claim "authorized" while the
    // connector is actually failing (observed: invalid_client at exchange).
    try {
      const meta = await this.exchange(connectorId, spec, clientId, code, redirectUri, session.codeVerifier);
      if (session.done) {
        res.writeHead(410).end(FAIL_PAGE);
        return;
      }
      await this.deps.onToken(connectorId, meta.accessToken, meta.meta);
      try {
        res.writeHead(200, { 'Content-Type': 'text/html' }).end(DONE_PAGE);
      } catch {
        /* socket already gone — grant is stored either way */
      }
      await this.finish(connectorId, session, 'connected');
    } catch (e) {
      try {
        res.writeHead(200, { 'Content-Type': 'text/html' }).end(FAIL_PAGE);
      } catch {
        /* socket already gone */
      }
      await this.finish(
        connectorId,
        session,
        'failed',
        e instanceof ExchangeFailure ? e.message : 'PLUGIN_BROWSER_EXCHANGE_FAILED',
      );
    }
  }

  /** One bounded token exchange; the code is used once. */
  private async exchange(
    connectorId: PluginConnectorId,
    spec: PluginBrowserFlowSpec,
    clientId: string,
    code: string,
    redirectUri: string,
    codeVerifier: string,
  ): Promise<{ accessToken: string; meta?: GrantTokenMeta }> {
    const fields: Record<string, string> = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: codeVerifier,
      ...(spec.extraToken ?? {}),
    };
    const secret = await this.clientSecret(connectorId, spec);
    if (secret !== null) fields.client_secret = secret;
    const parsed = new URL(spec.tokenUrl);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
      throw new Error('PLUGIN_BROWSER_ENDPOINT_DENIED');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
    let payload: Record<string, unknown> | null;
    try {
      const response = await this.deps.fetchImpl(spec.tokenUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(fields).toString(),
        redirect: 'manual',
        credentials: 'omit',
        signal: controller.signal,
      });
      payload = (await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
    } finally {
      clearTimeout(timer);
    }
    const accessToken =
      typeof payload?.access_token === 'string' && payload.access_token !== ''
        ? payload.access_token
        : null;
    if (accessToken === null) {
      const err = oauthErrorCode(payload?.error).toUpperCase();
      // The provider body can include identifying text. Retain only a fixed
      // diagnostic for a missing desktop-client secret.
      const detail = payload?.error_description === 'client_secret is missing.' ? 'client_secret is missing.' : '';
      throw new ExchangeFailure('PLUGIN_BROWSER_' + err + (detail !== '' ? ': ' + detail : ''));
    }
    const meta: GrantTokenMeta = {
      ...(connectorId === 'gmail' || connectorId === 'drive' ? { clientId } : {}),
      ...(typeof payload?.refresh_token === 'string' && payload.refresh_token !== ''
        ? { refreshToken: payload.refresh_token }
        : {}),
      ...(typeof payload?.expires_in === 'number' && payload.expires_in > 0
        ? { expiresAt: Date.now() + payload.expires_in * 1000 }
        : {}),
      ...(typeof payload?.scope === 'string' && payload.scope !== ''
        ? { scope: payload.scope }
        : {}),
    };
    return {
      accessToken,
      ...(Object.keys(meta).length > 0 ? { meta } : {}),
    };
  }
}
