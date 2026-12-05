// Device-authorization connect for plugin connectors (RFC 8628-style).
// Official desktop sign-in only: the endpoint pair + scope live in the
// connector's PLUGIN_DEVICE_FLOWS spec (compile-time constants), the OAuth
// client id comes from operator configuration or the connector's env var —
// never embedded in the product, never a client secret. The acquired token
// goes straight into the existing vault path (PluginStore.storeToken) so it
// earns Connected only through the normal verified identity probe.

import {
  PLUGIN_DEVICE_FLOWS,
  isAllowedExternalUrl,
  type PluginConnectInfo,
  type PluginConnectorId,
} from '@muse-code-desktop/shared-contracts';

import { oauthErrorCode } from './oauth-errors.js';

const POLL_MIN_INTERVAL_MS = 5_000;
const DEVICE_CODE_TIMEOUT_MS = 15_000;

interface FlowSession {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  deviceCode: string;
  intervalMs: number;
  timer: ReturnType<typeof setTimeout> | null;
  controller: AbortController;
  done: boolean;
}

interface DeviceCodeResponse {
  device_code?: unknown;
  user_code?: unknown;
  verification_uri?: unknown;
  interval?: unknown;
  expires_in?: unknown;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
}

/** Grant metadata carried beside the access token so the store can persist
 * a refresh-capable credential envelope (host-side only). */
export interface GrantTokenMeta {
  readonly clientId?: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
  readonly scope?: string;
}

export interface DeviceFlowDeps {
  readonly fetchImpl: typeof fetch;
  /** Opens the verification URI in the system browser (allowlist-checked). */
  readonly openBrowser?: (url: string) => void | Promise<void>;
  /** Resolves the configured OAuth client id (public identifier). */
  readonly clientIdOf: (id: PluginConnectorId) => Promise<string | null>;
  /** Commits the acquired token through the normal vault+probe path. */
  readonly onToken: (
    id: PluginConnectorId,
    token: string,
    meta?: GrantTokenMeta,
  ) => Promise<void>;
  readonly emit: () => void;
  readonly env?: NodeJS.ProcessEnv;
  /** Test hook: clamp floor for the poll interval (default 5s). */
  readonly pollMinIntervalMs?: number;
}

function publicInfo(
  state: PluginConnectInfo['state'],
  s?: Partial<FlowSession> & { error?: string },
): PluginConnectInfo {
  return {
    state,
    mode: 'device',
    ...(s?.userCode !== undefined ? { userCode: s.userCode } : {}),
    ...(s?.verificationUri !== undefined
      ? { verificationUri: s.verificationUri }
      : {}),
    ...(s?.expiresAt !== undefined ? { expiresAt: s.expiresAt } : {}),
    ...(s?.error !== undefined ? { error: s.error } : {}),
  };
}

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  fields: Record<string, string>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  // Endpoints are compile-time constants from PLUGIN_DEVICE_FLOWS; still
  // re-assert https + expected origin before any request leaves the box.
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
    throw new Error('PLUGIN_DEVICE_ENDPOINT_DENIED');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEVICE_CODE_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetchImpl(url, {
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
    // Device-flow errors arrive as {error: '...'} JSON bodies (often on a
    // 400 status, e.g. authorization_pending) — return the payload and let
    // the caller interpret the error field.
    const payload = (await response.json().catch(() => null)) as
      | Record<string, unknown>
      | null;
    if (payload === null || typeof payload !== 'object')
      throw new Error(
        response.ok ? 'PLUGIN_DEVICE_BAD_RESPONSE' : 'PLUGIN_DEVICE_HTTP_' + response.status,
      );
    return payload;
  } catch (e) {
    if (signal.aborted) throw new Error('PLUGIN_DEVICE_CANCELLED');
    if (e instanceof Error && /^PLUGIN_DEVICE_(?:BAD_RESPONSE|HTTP_[1-5][0-9]{2})$/.test(e.message)) throw e;
    throw new Error('PLUGIN_DEVICE_REQUEST_FAILED');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

export class DeviceFlowManager {
  private readonly sessions = new Map<PluginConnectorId, FlowSession>();
  private readonly failures = new Map<PluginConnectorId, string>();

  constructor(private readonly deps: DeviceFlowDeps) {}

  info(connectorId: PluginConnectorId): PluginConnectInfo {
    const spec = PLUGIN_DEVICE_FLOWS[connectorId];
    if (spec === undefined) return publicInfo('idle');
    const session = this.sessions.get(connectorId);
    if (session !== undefined && !session.done)
      return publicInfo('awaiting-user', session);
    const failure = this.failures.get(connectorId);
    if (failure !== undefined) return publicInfo('failed', { error: failure });
    return publicInfo('idle');
  }

  async cancel(connectorId: PluginConnectorId): Promise<void> {
    const session = this.sessions.get(connectorId);
    if (session === undefined) return;
    session.done = true;
    session.controller.abort();
    if (session.timer !== null) clearTimeout(session.timer);
    this.sessions.delete(connectorId);
    this.deps.emit();
  }

  async start(connectorId: PluginConnectorId): Promise<PluginConnectInfo> {
    const spec = PLUGIN_DEVICE_FLOWS[connectorId];
    if (spec === undefined) throw new Error('PLUGIN_NO_DEVICE_FLOW');
    const existing = this.sessions.get(connectorId);
    if (existing !== undefined && !existing.done)
      return publicInfo('awaiting-user', existing);
    this.failures.delete(connectorId);
    let clientId: string | null = null;
    const env = this.deps.env ?? process.env;
    for (const envName of spec.clientIdEnvs) {
      const v = env[envName];
      if (typeof v === 'string' && v.trim() !== '') {
        clientId = v;
        break;
      }
    }
    clientId = clientId ?? (await this.deps.clientIdOf(connectorId));
    if (typeof clientId !== 'string' || clientId.trim() === '')
      throw new Error('PLUGIN_NEEDS_APP_REGISTRATION');

    const controller = new AbortController();
    let payload: Record<string, unknown>;
    try {
      payload = await postForm(
        this.deps.fetchImpl,
        spec.deviceCodeUrl,
        { client_id: clientId.trim(), scope: spec.scope },
        controller.signal,
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : 'PLUGIN_DEVICE_FAILED';
      this.failures.set(connectorId, message);
      throw e;
    }
    const body = payload as DeviceCodeResponse & { error?: unknown };
    if (typeof body.error === 'string' && body.error !== '')
      throw new Error(
        'PLUGIN_DEVICE_' +
          oauthErrorCode(body.error).toUpperCase(),
      );
    const deviceCode =
      typeof body.device_code === 'string' ? body.device_code : null;
    const userCode = typeof body.user_code === 'string' ? body.user_code : null;
    const verificationUri =
      typeof body.verification_uri === 'string' ? body.verification_uri : null;
    if (deviceCode === null || userCode === null || verificationUri === null)
      throw new Error('PLUGIN_DEVICE_BAD_RESPONSE');
    // The verification page must be the provider's own device-login host —
    // never a caller- or response-supplied arbitrary URL.
    let uri: URL;
    try {
      uri = new URL(verificationUri);
    } catch {
      throw new Error('PLUGIN_DEVICE_BAD_URI');
    }
    const host = uri.hostname.toLowerCase();
    if (
      uri.protocol !== 'https:' ||
      !spec.verificationHosts.includes(host) ||
      !isAllowedExternalUrl(verificationUri)
    )
      throw new Error('PLUGIN_DEVICE_BAD_URI');
    const intervalMs = Math.max(
      this.deps.pollMinIntervalMs ?? POLL_MIN_INTERVAL_MS,
      (typeof body.interval === 'number' && body.interval > 0
        ? body.interval
        : 5) * 1000,
    );
    const expiresInSec =
      typeof body.expires_in === 'number' && body.expires_in > 0
        ? Math.min(body.expires_in, 1800)
        : 900;
    const session: FlowSession = {
      userCode: userCode.slice(0, 64),
      verificationUri,
      expiresAt: Date.now() + expiresInSec * 1000,
      deviceCode,
      intervalMs,
      timer: null,
      controller,
      done: false,
    };
    this.sessions.set(connectorId, session);
    // Open the official device page in the system browser (best-effort —
    // the card still shows code + URI if opening fails).
    try {
      await this.deps.openBrowser?.(verificationUri);
    } catch {
      /* opening the page is best-effort; the code card remains */
    }
    this.deps.emit();
    session.timer = setTimeout(
      () => void this.poll(connectorId, session, clientId.trim()),
      intervalMs,
    );
    return publicInfo('awaiting-user', session);
  }

  private async poll(
    connectorId: PluginConnectorId,
    session: FlowSession,
    clientId: string,
  ): Promise<void> {
    if (session.done) return;
    const spec = PLUGIN_DEVICE_FLOWS[connectorId]!;
    const finish = async (state: 'connected' | 'failed' | 'cancelled', error?: string) => {
      if (session.done || this.sessions.get(connectorId) !== session) return;
      session.done = true;
      this.sessions.delete(connectorId);
      if (state === 'failed' && error !== undefined)
        this.failures.set(connectorId, error);
      this.deps.emit();
    };
    if (Date.now() > session.expiresAt) {
      await finish('failed', 'PLUGIN_DEVICE_EXPIRED');
      return;
    }
    let tokenPayload: TokenResponse;
    try {
      tokenPayload = (await postForm(
        this.deps.fetchImpl,
        spec.tokenUrl,
        {
          client_id: clientId,
          device_code: session.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        },
        session.controller.signal,
      )) as TokenResponse;
    } catch (e) {
      const message = e instanceof Error ? e.message : 'PLUGIN_DEVICE_FAILED';
      if (message === 'PLUGIN_DEVICE_CANCELLED') {
        await finish('cancelled');
        return;
      }
      await finish('failed', message);
      return;
    }
    if (session.done || this.sessions.get(connectorId) !== session) return;
    if (typeof tokenPayload.access_token === 'string' && tokenPayload.access_token !== '') {
      try {
        const meta: GrantTokenMeta = {
          ...(typeof tokenPayload.refresh_token === 'string' &&
          tokenPayload.refresh_token !== ''
            ? { refreshToken: tokenPayload.refresh_token }
            : {}),
          ...(typeof tokenPayload.expires_in === 'number' &&
          tokenPayload.expires_in > 0
            ? { expiresAt: Date.now() + tokenPayload.expires_in * 1000 }
            : {}),
          ...(typeof tokenPayload.scope === 'string' &&
          tokenPayload.scope !== ''
            ? { scope: tokenPayload.scope }
            : {}),
        };
        await this.deps.onToken(
          connectorId,
          tokenPayload.access_token,
          Object.keys(meta).length > 0 ? meta : undefined,
        );
        await finish('connected');
      } catch {
        await finish('failed', 'PLUGIN_TOKEN_STORE_FAILED');
      }
      return;
    }
    const error = typeof tokenPayload.error === 'string' ? tokenPayload.error : '';
    if (error === 'authorization_pending' || error === 'slow_down') {
      const wait =
        error === 'slow_down' ? session.intervalMs + 5000 : session.intervalMs;
      session.timer = setTimeout(
        () => void this.poll(connectorId, session, clientId),
        wait,
      );
      return;
    }
    await finish(
      'failed',
      'PLUGIN_DEVICE_' +
        (error !== '' ? oauthErrorCode(error).toUpperCase() : 'DENIED'),
    );
  }
}
