// Authorization-code + PKCE loopback connect: exact official endpoints,
// S256 challenge, one-time state, loopback-only listener, refresh metadata
// carried into the grant envelope, codes never committed for bad state.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserFlowManager } from './oauth-browser.js';
import type { GrantTokenMeta } from './oauth.js';
import type { PluginConnectorId } from '@muse-code-desktop/shared-contracts';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface Call {
  url: string;
  body: URLSearchParams;
}

function manager(over: {
  tokenHandler: (body: URLSearchParams) => Response;
  clientId?: string | null;
  clientSecret?: string | null;
  env?: NodeJS.ProcessEnv;
}): {
  m: BrowserFlowManager;
  calls: Call[];
  opened: string[];
  tokens: [string, string, GrantTokenMeta | undefined][];
} {
  const calls: Call[] = [];
  const opened: string[] = [];
  const tokens: [string, string, GrantTokenMeta | undefined][] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    const body = new URLSearchParams(
      String((init as RequestInit | undefined)?.body ?? ''),
    );
    calls.push({ url: String(url), body });
    return over.tokenHandler(body);
  }) as typeof fetch;
  const m = new BrowserFlowManager({
    fetchImpl,
    openBrowser: (u) => {
      opened.push(u);
    },
    clientIdOf: async () =>
      over.clientId !== undefined ? over.clientId : 'client-123',
    clientSecretOf: async () => over.clientSecret ?? null,
    onToken: async (id, token, meta) => {
      tokens.push([id, token, meta]);
    },
    emit: () => undefined,
    ...(over.env !== undefined ? { env: over.env } : {}),
  });
  return { m, calls, opened, tokens };
}

/** Drive the loopback callback exactly like the provider redirect. */
async function callback(
  authorizeUrl: string,
  params: Record<string, string>,
): Promise<Response> {
  const redirect = new URL(authorizeUrl).searchParams.get('redirect_uri');
  assert.ok(redirect !== null, 'authorize URL carries redirect_uri');
  const cb = new URL(redirect);
  assert.ok(cb.hostname === '127.0.0.1' || cb.hostname === 'localhost', 'only a declared loopback redirect');
  // The provider-facing localhost URI is preserved; this offline callback
  // drives the actual listener directly without machine DNS configuration.
  cb.hostname = '127.0.0.1';
  for (const [k, v] of Object.entries(params)) cb.searchParams.set(k, v);
  return fetch(cb.toString());
}

function settle(m: BrowserFlowManager, id: PluginConnectorId): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 8000;
    const tick = () => {
      const info = m.info(id);
      if (info.state !== 'awaiting-user') return resolve();
      if (Date.now() > deadline) return reject(new Error('flow did not settle'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

describe('plugin authorization-code + PKCE connect', () => {
  it('requires a product client id — nothing is embedded', async () => {
    const { m } = manager({
      tokenHandler: () => json({}),
      clientId: null,
      env: {},
    });
    await assert.rejects(() => m.start('gmail'), /PLUGIN_NEEDS_APP_REGISTRATION/);
  });

  it('refuses connectors without a declared browser flow', async () => {
    const { m } = manager({ tokenHandler: () => json({}) });
    await assert.rejects(() => m.start('github'), /PLUGIN_NO_BROWSER_FLOW/);
  });

  it('opens the official Google authorize URL with S256 + loopback redirect', async () => {
    const { m, opened, calls, tokens } = manager({
      tokenHandler: () =>
        json({
          access_token: 'g-access',
          refresh_token: 'g-refresh',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/gmail.readonly',
        }),
    });
    try {
      const info = await m.start('gmail');
      assert.equal(info.state, 'awaiting-user');
      assert.equal(info.mode, 'browser');
      assert.equal(opened.length, 1);
      const u = new URL(opened[0]!);
      assert.equal(u.origin, 'https://accounts.google.com');
      assert.equal(u.searchParams.get('client_id'), 'client-123');
      assert.equal(
        u.searchParams.get('scope'),
        'https://www.googleapis.com/auth/gmail.readonly',
      );
      const redirect = u.searchParams.get('redirect_uri')!;
      assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/oauth2\/callback$/.test(redirect));
      const challenge = u.searchParams.get('code_challenge')!;
      assert.ok(challenge.length > 20);
      assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(u.searchParams.get('access_type'), 'offline');
      const state = u.searchParams.get('state')!;
      assert.ok(state.length > 20);

      // Wrong state → rejected, session keeps waiting.
      const bad = await callback(opened[0]!, { code: 'x', state: 'wrong' });
      assert.equal(bad.status, 400);
      assert.equal(m.info('gmail').state, 'awaiting-user');

      // Correct state + code → exchange → grant envelope with refresh meta.
      const ok = await callback(opened[0]!, { code: 'code-1', state });
      assert.equal(ok.status, 200);
      // The success page is served only after exchange + persistence succeed.
      assert.match(await ok.text(), /authorized/);
      await settle(m, 'gmail');
      assert.equal(tokens.length, 1);
      assert.equal(tokens[0]![1], 'g-access');
      assert.equal(tokens[0]![2]?.refreshToken, 'g-refresh');
      assert.ok(tokens[0]![2]?.expiresAt !== undefined);
      assert.equal(
        tokens[0]![2]?.scope,
        'https://www.googleapis.com/auth/gmail.readonly',
      );
      const exchange = calls.find((c) => c.url === 'https://oauth2.googleapis.com/token');
      assert.ok(exchange !== undefined);
      assert.equal(exchange.body.get('grant_type'), 'authorization_code');
      assert.equal(exchange.body.get('code'), 'code-1');
      assert.equal(exchange.body.get('redirect_uri'), redirect);
      assert.equal(exchange.body.get('client_id'), 'client-123');
      const verifier = exchange.body.get('code_verifier')!;
      assert.ok(verifier.length > 20);
      assert.notEqual(verifier, challenge);
      assert.equal(m.info('gmail').state, 'idle');
    } finally {
      await m.cancel('gmail');
    }
  });

  it('provider error on the callback fails the session cleanly', async () => {
    const { m, opened, tokens } = manager({
      tokenHandler: () => json({ access_token: 'unused' }),
    });
    try {
      await m.start('dropbox');
      assert.equal(new URL(new URL(opened[0]!).searchParams.get('redirect_uri')!).hostname, 'localhost', 'provider registration URI remains unchanged');
      const session = (m as unknown as {sessions:Map<string,{server:import('node:http').Server}>}).sessions.get('dropbox')!;
      const address = session.server.address();
      assert.ok(address && typeof address !== 'string');
      assert.equal(address.address, '127.0.0.1', 'the actual listener binds only numeric loopback');
      const state = new URL(opened[0]!).searchParams.get('state')!;
      assert.equal((await callback(opened[0]!, { error: 'access_denied', state: 'stale' })).status, 400);
      assert.equal(m.info('dropbox').state, 'awaiting-user');
      const res = await callback(opened[0]!, { error: 'access_denied', state });
      assert.equal(res.status, 200);
      await settle(m, 'dropbox');
      const info = m.info('dropbox');
      assert.equal(info.state, 'failed');
      assert.match(info.error ?? '', /ACCESS_DENIED/);
      assert.equal(tokens.length, 0);
    } finally {
      await m.cancel('dropbox');
    }
  });

  it('token exchange failure reports failed, never connected — and shows no success page', async () => {
    const { m, opened, tokens } = manager({
      tokenHandler: () => json({ error: 'invalid_grant' }, 400),
    });
    try {
      await m.start('drive');
      const u = new URL(opened[0]!);
      const res = await callback(opened[0]!, {
        code: 'code-1',
        state: u.searchParams.get('state')!,
      });
      await settle(m, 'drive');
      // Regression: the browser must NOT render "connector authorized" when
      // the exchange failed — that page previously shipped before exchange ran.
      assert.doesNotMatch(await res.text(), /authorized/);
      assert.equal(m.info('drive').state, 'failed');
      assert.equal(tokens.length, 0);
    } finally {
      await m.cancel('drive');
    }
  });

  it('keeps arbitrary provider and transport errors out of public browser state', async () => {
    for (const transportFailure of [false, true]) {
      const { m, opened } = manager({ tokenHandler: () => {
        if (transportFailure) throw Error('private synthetic transport message');
        return json({ error: 'SYNTHETIC_PROVIDER_ACCOUNT', error_description: 'synthetic@example.invalid' }, 400);
      } });
      try {
        await m.start('drive');
        const state = new URL(opened[0]!).searchParams.get('state')!;
        await callback(opened[0]!, { code: 'synthetic-code', state });
        await settle(m, 'drive');
        assert.equal(m.info('drive').error, transportFailure ? 'PLUGIN_BROWSER_EXCHANGE_FAILED' : 'PLUGIN_BROWSER_PROVIDER_ERROR');
      } finally {
        await m.cancel('drive');
      }
    }
  });

  it('a DEV-configured client secret is sent at exchange (Desktop clients)', async () => {
    const { m, opened, calls } = manager({
      clientSecret: 'desktop-issued-secret',
      tokenHandler: () =>
        json({ access_token: 'g-access', refresh_token: 'g-refresh', expires_in: 3600 }),
    });
    try {
      await m.start('gmail');
      const u = new URL(opened[0]!);
      await callback(opened[0]!, {
        code: 'code-1',
        state: u.searchParams.get('state')!,
      });
      await settle(m, 'gmail');
      const exchange = calls.find((c) => c.url === 'https://oauth2.googleapis.com/token');
      assert.ok(exchange !== undefined);
      assert.equal(exchange.body.get('client_secret'), 'desktop-issued-secret');
      // Env var still takes precedence over the configured secret.
      const m2 = manager({
        clientSecret: 'configured-secret',
        env: { MUXCODE_GOOGLE_CLIENT_SECRET: 'env-secret' },
        tokenHandler: () => json({ access_token: 'x' }),
      });
      try {
        await m2.m.start('gmail');
        const u2 = new URL(m2.opened[0]!);
        await callback(m2.opened[0]!, { code: 'c', state: u2.searchParams.get('state')! });
        await settle(m2.m, 'gmail');
        assert.equal(
          m2.calls.find((c) => c.url.includes('/token'))?.body.get('client_secret'),
          'env-secret',
        );
      } finally {
        await m2.m.cancel('gmail');
      }
    } finally {
      await m.cancel('gmail');
    }
  });

  it('exchange failure surfaces the provider error_description for diagnosis', async () => {
    // Google answers a confidential (Web-app) client missing its secret with
    // invalid_request + "client_secret is missing." — the surfaced error must
    // carry that hint or the owner sees an opaque PLUGIN_BROWSER_* code.
    const { m, opened, tokens } = manager({
      tokenHandler: () =>
        json(
          {
            error: 'invalid_request',
            error_description: 'client_secret is missing.',
          },
          400,
        ),
    });
    try {
      await m.start('gmail');
      const u = new URL(opened[0]!);
      await callback(opened[0]!, {
        code: 'code-1',
        state: u.searchParams.get('state')!,
      });
      await settle(m, 'gmail');
      const info = m.info('gmail');
      assert.equal(info.state, 'failed');
      assert.match(info.error ?? '', /PLUGIN_BROWSER_INVALID_REQUEST/);
      assert.match(info.error ?? '', /client_secret is missing/);
      assert.equal(tokens.length, 0);
    } finally {
      await m.cancel('gmail');
    }
  });

  it('cancel closes the listener and clears the session', async () => {
    const { m, opened, tokens } = manager({
      tokenHandler: () => json({ access_token: 'x' }),
    });
    await m.start('gmail');
    const redirect = new URL(opened[0]!).searchParams.get('redirect_uri')!;
    await m.cancel('gmail');
    await assert.rejects(fetch(redirect));
    assert.equal(tokens.length, 0);
    assert.equal(m.info('gmail').state, 'idle');
  });
});
