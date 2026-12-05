// Device-authorization connect: exact official endpoints only, operator
// client id required, verification URI host-checked, pending/denied/expired
// handled, token committed through the vault path (never logged/returned).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DeviceFlowManager } from './oauth.js';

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
  handler: (url: string, body: URLSearchParams) => Response;
  clientId?: string | null;
  env?: NodeJS.ProcessEnv;
}): {
  m: DeviceFlowManager;
  calls: Call[];
  opened: string[];
  tokens: [string, string][];
  emitted: number;
} {
  const calls: Call[] = [];
  const opened: string[] = [];
  const tokens: [string, string][] = [];
  let emitted = 0;
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    const body = new URLSearchParams(String((init as RequestInit | undefined)?.body ?? ''));
    calls.push({ url: String(url), body });
    return over.handler(String(url), body);
  }) as typeof fetch;
  const m = new DeviceFlowManager({
    fetchImpl,
    openBrowser: (u) => {
      opened.push(u);
    },
    clientIdOf: async () => over.clientId !== undefined ? over.clientId : 'client-123',
    onToken: async (id, token) => {
      tokens.push([id, token]);
    },
    emit: () => {
      emitted += 1;
    },
    env: over.env ?? {},
    pollMinIntervalMs: 0,
  });
  return { m, calls, opened, tokens, get emitted() { return emitted; } };
}

const DEVICE = {
  device_code: 'dev-xyz',
  user_code: 'ABCD-EFGH',
  verification_uri: 'https://github.com/login/device',
  interval: 0.001,
  expires_in: 900,
};

function settle(m: DeviceFlowManager, id: 'github' | 'outlook'): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const tick = () => {
      const info = m.info(id);
      if (info.state !== 'awaiting-user') return resolve();
      if (Date.now() > deadline) return reject(new Error('flow did not settle'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

describe('plugin device-authorization connect', () => {
  it('requires an operator client id — nothing is embedded', async () => {
    const { m } = manager({ handler: () => json({}), clientId: null, env: {} });
    await assert.rejects(() => m.start('github'), /PLUGIN_NEEDS_APP_REGISTRATION/);
  });

  it('refuses connectors without a declared device flow', async () => {
    const { m } = manager({ handler: () => json({}) });
    await assert.rejects(() => m.start('gmail'), /PLUGIN_NO_DEVICE_FLOW/);
  });

  it('posts client_id+scope to the exact github endpoint and opens the verified URI', async () => {
    const { m, calls, opened, tokens } = manager({
      handler: (url) =>
        url === 'https://github.com/login/device/code'
          ? json(DEVICE)
          : json({ access_token: 'tok-1' }),
    });
    const info = await m.start('github');
    assert.equal(info.state, 'awaiting-user');
    assert.equal(info.userCode, 'ABCD-EFGH');
    assert.equal(info.verificationUri, 'https://github.com/login/device');
    assert.equal(calls[0]?.url, 'https://github.com/login/device/code');
    assert.equal(calls[0]?.body.get('client_id'), 'client-123');
    assert.equal(calls[0]?.body.get('scope'), 'public_repo');
    assert.deepEqual(opened, ['https://github.com/login/device']);
    await settle(m, 'github');
    const tokenCall = calls.find((c) => c.url === 'https://github.com/login/oauth/access_token');
    assert.ok(tokenCall !== undefined);
    assert.equal(tokenCall.body.get('device_code'), 'dev-xyz');
    assert.equal(tokenCall.body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
    assert.deepEqual(tokens, [['github', 'tok-1']]);
    assert.equal(m.info('github').state, 'idle');
  });

  it('keeps polling on authorization_pending until the token arrives', async () => {
    let polls = 0;
    const { m, tokens } = manager({
      handler: (url) =>
        url.endsWith('/device/code')
          ? json(DEVICE)
          : json(++polls < 3 ? { error: 'authorization_pending' } : { access_token: 'tok-2' }),
    });
    await m.start('github');
    await settle(m, 'github');
    assert.ok(polls >= 3, `polls=${polls}`);
    assert.deepEqual(tokens, [['github', 'tok-2']]);
  });

  it('reports access_denied as a failed state, not a crash', async () => {
    const { m } = manager({
      handler: (url) =>
        url.endsWith('/device/code') ? json(DEVICE) : json({ error: 'access_denied' }),
    });
    await m.start('github');
    await settle(m, 'github');
    const info = m.info('github');
    assert.equal(info.state, 'failed');
    assert.match(info.error ?? '', /ACCESS_DENIED/);
  });

  it('discards unknown provider errors during activation and polling', async () => {
    const rejected = { error: 'SYNTHETIC_PRIVATE_PROVIDER_MESSAGE', error_description: 'synthetic@example.invalid' };
    const start = manager({ handler: () => json(rejected, 400) });
    await assert.rejects(start.m.start('github'), { message: 'PLUGIN_DEVICE_PROVIDER_ERROR' });
    const poll = manager({ handler: url => url.endsWith('/device/code') ? json(DEVICE) : json(rejected) });
    await poll.m.start('github');
    await settle(poll.m, 'github');
    assert.equal(poll.m.info('github').error, 'PLUGIN_DEVICE_PROVIDER_ERROR');
  });

  it('rejects a verification URI outside the connector hosts', async () => {
    const { m, opened } = manager({
      handler: () =>
        json({ ...DEVICE, verification_uri: 'https://evil.example.com/device' }),
    });
    await assert.rejects(() => m.start('github'), /PLUGIN_DEVICE_BAD_URI/);
    assert.equal(opened.length, 0);
  });

  it('cancel stops polling and reports cancellation', async () => {
    let polls = 0;
    const { m, tokens } = manager({
      handler: (url) =>
        url.endsWith('/device/code')
          ? json(DEVICE)
          : (++polls, json({ error: 'authorization_pending' })),
    });
    await m.start('github');
    await m.cancel('github');
    await new Promise((r) => setTimeout(r, 30));
    const settled = polls;
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(polls, settled, 'no polls after cancel');
    assert.equal(tokens.length, 0);
    assert.equal(m.info('github').state, 'idle');
  });

  it('entra device flow uses the declared common endpoints and mail scope', async () => {
    const { m, calls, opened, tokens } = manager({
      handler: (url) =>
        url === 'https://login.microsoftonline.com/common/oauth2/v2.0/devicecode'
          ? json({
              ...DEVICE,
              verification_uri: 'https://microsoft.com/devicelogin',
            })
          : json({ access_token: 'entra-tok' }),
    });
    const info = await m.start('outlook');
    assert.equal(info.verificationUri, 'https://microsoft.com/devicelogin');
    assert.equal(
      calls[0]?.body.get('scope'),
      'offline_access User.Read Mail.Read Mail.ReadWrite Mail.Send',
    );
    assert.deepEqual(opened, ['https://microsoft.com/devicelogin']);
    await settle(m, 'outlook');
    assert.deepEqual(tokens, [['outlook', 'entra-tok']]);
  });

  it('resolves the product client id from connector env vars before config', async () => {
    const { m, calls } = manager({
      handler: (url) =>
        url === 'https://github.com/login/device/code'
          ? json(DEVICE)
          : json({ access_token: 'tok-env' }),
      clientId: 'config-id',
      env: { MUXCODE_GITHUB_CLIENT_ID: 'env-id' },
    });
    await m.start('github');
    assert.equal(calls[0]?.body.get('client_id'), 'env-id');
    await m.cancel('github');
    // Sibling env vars share the Microsoft registration: outlook prefers
    // MUXCODE_MICROSOFT_CLIENT_ID over connector-specific config.
    const ms = manager({
      handler: (url) =>
        url.endsWith('/devicecode')
          ? json({ ...DEVICE, verification_uri: 'https://microsoft.com/devicelogin' })
          : json({ access_token: 'x' }),
      clientId: 'config-id',
      env: { MUXCODE_MICROSOFT_CLIENT_ID: 'ms-shared', MUXCODE_OUTLOOK_CLIENT_ID: 'ms-outlook' },
    });
    await ms.m.start('outlook');
    assert.equal(ms.calls[0]?.body.get('client_id'), 'ms-shared');
    await ms.m.cancel('outlook');
  });

  it('carries refresh metadata into the grant envelope on token success', async () => {
    const metas: (import('./oauth.js').GrantTokenMeta | undefined)[] = [];
    const calls: Call[] = [];
    const m = new DeviceFlowManager({
      fetchImpl: (async (url: unknown, init?: RequestInit) => {
        calls.push({
          url: String(url),
          body: new URLSearchParams(String(init?.body ?? '')),
        });
        return String(url).endsWith('/device/code')
          ? json(DEVICE)
          : json({
              access_token: 'tok-refresh',
              refresh_token: 'r-1',
              expires_in: 7200,
              scope: 'public_repo',
            });
      }) as typeof fetch,
      clientIdOf: async () => 'client-123',
      onToken: async (_id, _token, meta) => {
        metas.push(meta);
      },
      emit: () => undefined,
      env: {},
      pollMinIntervalMs: 0,
    });
    await m.start('github');
    await settle(m, 'github');
    assert.equal(metas.length, 1);
    assert.equal(metas[0]?.refreshToken, 'r-1');
    assert.ok((metas[0]?.expiresAt ?? 0) > Date.now());
    assert.equal(metas[0]?.scope, 'public_repo');
  });
});
