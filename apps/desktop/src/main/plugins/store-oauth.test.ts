// Cloud-connect grant lifecycle (Phase 1/5): OAuth envelopes in the OS
// vault, refresh-before-use, env-configured product registrations, browser
// connect dispatch, and the excel hybrid local side. Customer UX never
// sees secrets; Connected still requires the verified identity probe.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { spawn } from 'node:child_process';
import { PluginStore } from './store.js';
import { createMemoryVault } from './vault.js';
import { PLUGIN_CONNECTORS } from '@muse-code-desktop/shared-contracts';

// Cloud/mail fixtures model absent local tools; no machine installation discovery.
const absentLocalTool = () => ({ installed: false });

function stubFetch(handler: (url: string, init: RequestInit) => Response): typeof fetch {
  return (async (url: unknown, init?: RequestInit) =>
    handler(String(url), init ?? {})) as typeof fetch;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function waitForProbe(store: PluginStore, id: string): Promise<void> {
  for (let i = 0; i < 1500; i++) {
    const s = (await store.list()).find((x) => x.id === id);
    if (s && s.status !== 'verifying' && s.status !== 'verification-pending')
      return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`probe for ${id} did not settle`);
}

describe('plugin connect dispatch + product registration', () => {
  it('env client id → setup-required, no DEV configure needed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch(() => jsonResponse({})),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_GMAIL_CLIENT_ID: 'env-client-id' },
      { isPackaged: false },
    );
    try {
      const gmail = (await store.list()).find((s) => s.id === 'gmail')!;
      assert.equal(gmail.status, 'setup-required');
      assert.equal(gmail.clientIdConfigured, true);
      assert.equal(gmail.authMethod, 'browser');
      assert.equal(gmail.provider, 'Google');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('connectStart opens the official browser authorize URL host-side', async () => {
    const opened: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch(() => jsonResponse({})),
      'session',
      absentLocalTool,
      undefined,
      (u) => {
        opened.push(u);
      },
      { MUXCODE_GMAIL_CLIENT_ID: 'env-client-id' },
      { isPackaged: false },
    );
    try {
      const info = await store.connectStart('gmail');
      assert.equal(info.state, 'awaiting-user');
      assert.equal(info.mode, 'browser');
      assert.ok(info.authorizeUrl?.startsWith('https://accounts.google.com/'));
      assert.equal(opened.length, 1);
      // Re-open goes through the host — never an arbitrary renderer URL.
      await store.connectOpen('gmail');
      assert.equal(opened.length, 2);
      await store.connectCancel('gmail');
      const state = (await store.list()).find((s) => s.id === 'gmail')!;
      assert.equal(state.connect.state, 'idle');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('connectStart without product registration is honest', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch(() => jsonResponse({})),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      {},
      { isPackaged: false },
    );
    try {
      await assert.rejects(
        store.connectStart('gmail'),
        /PLUGIN_NEEDS_APP_REGISTRATION/,
      );
      const gmail = (await store.list()).find((s) => s.id === 'gmail')!;
      assert.equal(gmail.status, 'needs-app-registration');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('plugin grant envelope + refresh', () => {
  it('stores an OAuth envelope, refreshes an expired grant, and keeps Connected', async () => {
    const calls: { url: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch((url, init) => {
        calls.push({
          url,
          body: new URLSearchParams(String(init.body ?? '')),
          headers: (init.headers ?? {}) as Record<string, string>,
        });
        if (url === 'https://oauth2.googleapis.com/token')
          return jsonResponse({
            access_token: 'new-access',
            refresh_token: 'new-refresh',
            expires_in: 3600,
          });
        if (url === 'https://www.googleapis.com/drive/v3/about?fields=user')
          return jsonResponse({ user: { displayName: 'Ada Fixture' } });
        return jsonResponse([]);
      }),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_DRIVE_CLIENT_ID: 'ms-cid' },
      { isPackaged: false },
    );
    try {
      // Grant arrives expired → the lazy probe refreshes before probing.
      await store.storeGrant('drive', 'old-access', {
        refreshToken: 'r1', scope: 'https://www.googleapis.com/auth/drive',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'drive');
      const refreshCall = calls.find((c) => c.url.includes('/token'));
      assert.ok(refreshCall !== undefined);
      assert.equal(refreshCall.body.get('grant_type'), 'refresh_token');
      assert.equal(refreshCall.body.get('refresh_token'), 'r1');
      assert.equal(refreshCall.body.get('client_id'), 'ms-cid');
      const probe = calls.find((c) => c.url === 'https://www.googleapis.com/drive/v3/about?fields=user');
      assert.ok(probe !== undefined);
      assert.equal(probe.headers.Authorization, 'Bearer new-access');
      const state = (await store.list()).find((s) => s.id === 'drive')!;
      assert.equal(state.status, 'connected');
      assert.equal(state.accountLabel, 'Ada Fixture');
      // The read tool uses the refreshed access token — never the envelope.
      const before = calls.length;
      await store.readTool('drive', 'files_list', {});
      const apiCall = calls
        .slice(before)
        .find((c) => c.url.startsWith('https://www.googleapis.com/drive/v3/files'));
      assert.ok(apiCall !== undefined);
      assert.equal(apiCall.headers.Authorization, 'Bearer new-access');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('one provider grant never leaks across connectors (gmail grant != drive)', async () => {
    const calls: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch((url) => {
        calls.push(String(url));
        return jsonResponse({ displayName: 'Ada', emailAddress: 'a@x.com' });
      }),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_GOOGLE_CLIENT_ID: 'google-cid' },
      { isPackaged: false },
    );
    try {
      await store.storeGrant('gmail', 'gmail-access', {
        refreshToken: 'gmail-refresh',
        expiresAt: Date.now() + 3600_000,
      });
      await waitForProbe(store, 'gmail');
      const list = await store.list();
      const gmail = list.find((s) => s.id === 'gmail')!;
      const drive = list.find((s) => s.id === 'drive')!;
      assert.equal(gmail.hasToken, true);
      // Gmail's grant does not populate or satisfy Drive.
      assert.equal(drive.hasToken, false);
      assert.equal(drive.status, 'setup-required');
      // Drive reads cannot borrow Gmail's credential.
      await assert.rejects(
        store.readTool('drive', 'files_list', {}),
        /PLUGIN_NOT_CONFIGURED/,
      );
      // No Google API call was ever made for Drive with gmail's token.
      assert.ok(
        !calls.some((u) => u.includes('/drive/')),
        'no drive API call may fire without a drive grant',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('disconnect clears vault + verification + failures and returns to setup-required', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch((url) =>
        url === 'https://www.googleapis.com/drive/v3/about?fields=user'
          ? jsonResponse({ user: { displayName: 'Ada' } })
          : jsonResponse({}),
      ),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_DRIVE_CLIENT_ID: 'ms-cid' },
      { isPackaged: false },
    );
    try {
      await store.storeGrant('drive', 'live-access');
      await waitForProbe(store, 'drive');
      assert.equal(
        (await store.list()).find((s) => s.id === 'drive')!.status,
        'connected',
      );
      await store.forget('drive');
      const after = (await store.list()).find((s) => s.id === 'drive')!;
      assert.equal(after.status, 'setup-required');
      assert.equal(after.hasToken, false);
      assert.equal(after.accountLabel, undefined);
      // The grant is really gone — reads fail closed.
      await assert.rejects(
        store.readTool('drive', 'files_list', {}),
        /PLUGIN_NOT_CONFIGURED/,
      );
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('disconnect preserves the DEV app registration (no silent erase)', async () => {
    // Regression (2026-10-16): forget() deleted clientIds — a disconnect
    // after OAuth silently dropped the card to needs-app-registration,
    // hiding the Connect button entirely. Registration is product-level
    // config; disconnect clears only the credential + verification.
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch((url) =>
        url.includes('/drive/v3/about')
          ? jsonResponse({ user: { displayName: 'Ada', emailAddress: 'a@x.com' } })
          : jsonResponse({}),
      ),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      {},
      { isPackaged: false },
    );
    try {
      await store.configureApp('drive', 'g-cid', 'drive-secret');
      await store.storeGrant('drive', 'live-access');
      await waitForProbe(store, 'drive');
      assert.equal(
        (await store.list()).find((s) => s.id === 'drive')!.status,
        'connected',
      );
      await store.forget('drive');
      const after = (await store.list()).find((s) => s.id === 'drive')!;
      // Credential + verification cleared, but the registration survives —
      // the card returns to Ready-to-Connect, never needs-app-registration.
      assert.equal(after.status, 'setup-required');
      assert.equal(after.clientIdConfigured, true);
      assert.equal(after.hasToken, false);
      // Reconnect is possible immediately without re-entering the client id.
      const reopened: string[] = [];
      const store2 = new PluginStore(
        dir,
        createMemoryVault(),
        () => {},
        stubFetch(() => jsonResponse({})),
        'session',
        absentLocalTool,
        undefined,
        (u) => {
          reopened.push(u);
        },
        {},
        { isPackaged: false },
      );
      const info = await store2.connectStart('drive');
      assert.equal(info.state, 'awaiting-user');
      assert.ok(reopened[0]!.startsWith('https://accounts.google.com/'));
      await store2.connectCancel('drive');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refresh includes the product client_secret when configured, omits it when absent', async () => {
    for (const withSecret of [true, false]) {
      const bodies: URLSearchParams[] = [];
      const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
      const env: Record<string, string> = { MUXCODE_GOOGLE_CLIENT_ID: 'g-cid' };
      if (withSecret) env.MUXCODE_GOOGLE_CLIENT_SECRET = 'owner-secret';
      const store = new PluginStore(
        dir,
        createMemoryVault(),
        () => {},
        stubFetch((url, init) => {
          if (url === 'https://oauth2.googleapis.com/token') {
            bodies.push(new URLSearchParams(String(init.body ?? '')));
            return jsonResponse({ access_token: 'fresh', expires_in: 3600 });
          }
          return jsonResponse({ displayName: 'Ada', emailAddress: 'a@x.com' });
        }),
        'session',
        absentLocalTool,
        undefined,
        undefined,
        env,
        { isPackaged: false },
      );
      try {
        await store.storeGrant('gmail', 'old', {
          refreshToken: 'r1',
          expiresAt: Date.now() - 60_000,
        });
        await waitForProbe(store, 'gmail');
        assert.equal(bodies.length, 1);
        const body = bodies[0];
        assert.equal(body.get('grant_type'), 'refresh_token');
        assert.equal(body.get('client_id'), 'g-cid');
        if (withSecret) assert.equal(body.get('client_secret'), 'owner-secret');
        else assert.equal(body.get('client_secret'), null);
        // The renderer-facing state never carries the owner secret.
        const serialized = JSON.stringify(await store.list());
        assert.ok(!serialized.includes('owner-secret'));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('a DEV-configured client secret joins the refresh exchange via the vault', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const bodies: URLSearchParams[] = [];
    const vault = createMemoryVault();
    const store = new PluginStore(
      dir,
      vault,
      () => {},
      stubFetch((url, init) => {
        if (url.includes('/token')) {
          bodies.push(new URLSearchParams(String(init.body ?? '')));
          return jsonResponse({ access_token: 'fresh', expires_in: 3600 });
        }
        return jsonResponse({ emailAddress: 'a@x.com' });
      }),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      // No MUXCODE_GOOGLE_CLIENT_SECRET in env → the DEV-configured secret
      // in the encrypted vault supplies the exchange instead.
      {},
      { isPackaged: false },
    );
    try {
      await store.configureApp('gmail', 'g-cid', 'desktop-issued-secret');
      await store.storeGrant('gmail', 'old', {
        refreshToken: 'r1',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'gmail');
      assert.equal(bodies.length, 1);
      assert.equal(bodies[0].get('client_secret'), 'desktop-issued-secret');
      const serialized = JSON.stringify(await store.list());
      assert.ok(!serialized.includes('desktop-issued-secret'));
      // Empty secret removes the configured one.
      await store.configureApp('gmail', 'g-cid', '');
      bodies.length = 0;
      await store.storeGrant('gmail', 'old2', {
        refreshToken: 'r2',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'gmail');
      assert.equal(bodies[0].get('client_secret'), null);
      // Connectors without a declared secret slot reject one.
      await assert.rejects(
        store.configureApp('dropbox', 'd-cid', 'nope'),
        /PLUGIN_SECRET_DENIED/,
      );
      // Whitespace from a clipboard paste is normalized on store AND on use —
      // an untrimmed secret surfaces at Google as invalid_client.
      await store.configureApp('gmail', ' g-cid ', '  pad-secret\n');
      bodies.length = 0;
      await store.storeGrant('gmail', 'old3', {
        refreshToken: 'r3',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'gmail');
      assert.equal(bodies[0].get('client_secret'), 'pad-secret');
      assert.equal(bodies[0].get('client_id'), 'g-cid');
      // A secret that reached the vault padded (pre-normalization saves, like
      // the owner's Oct-8 entry) is still trimmed at use — no re-save needed.
      await vault.store('gmailsecret', '  legacy-pad\n');
      bodies.length = 0;
      await store.storeGrant('gmail', 'old4', {
        refreshToken: 'r4',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'gmail');
      assert.equal(bodies[0].get('client_secret'), 'legacy-pad');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('drive reuses the same-client sibling vault secret (one Google OAuth client)', async () => {
    // Owner state: ONE Google desktop OAuth client registered for both gmail
    // and drive; the secret was saved once under `gmailsecret`. Drive's own
    // `<id>secret` key is absent — exchange + refresh must still find it.
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const bodies: URLSearchParams[] = [];
    const opened: string[] = [];
    const vault = createMemoryVault();
    const store = new PluginStore(
      dir,
      vault,
      () => {},
      stubFetch((url, init) => {
        if (url === 'https://oauth2.googleapis.com/token') {
          bodies.push(new URLSearchParams(String(init.body ?? '')));
          return jsonResponse({
            access_token: 'd-access',
            refresh_token: 'd-refresh',
            expires_in: 3600,
            scope: 'https://www.googleapis.com/auth/drive.readonly',
          });
        }
        return jsonResponse({ displayName: 'Ada', emailAddress: 'a@x.com' });
      }),
      'session',
      absentLocalTool,
      undefined,
      (u) => {
        opened.push(u);
      },
      {},
      { isPackaged: false },
    );
    try {
      await store.configureApp('gmail', 'shared-cid', 'shared-secret');
      await store.configureApp('drive', 'shared-cid');

      // Exchange path: the OAuth callback's token POST carries the sibling
      // secret — the exact request Google rejected with missing client_secret.
      await store.connectStart('drive');
      const u = new URL(opened[0]!);
      const cb = new URL(u.searchParams.get('redirect_uri')!);
      cb.searchParams.set('code', 'd-code');
      cb.searchParams.set('state', u.searchParams.get('state')!);
      const res = await fetch(cb.toString());
      assert.equal(res.status, 200);
      const ex = bodies.find((b) => b.get('grant_type') === 'authorization_code');
      assert.equal(ex?.get('client_id'), 'shared-cid');
      assert.equal(ex?.get('client_secret'), 'shared-secret');
      await waitForProbe(store, 'drive');

      // Refresh path: same sibling reuse for the drive grant's own refresh.
      bodies.length = 0;
      await store.storeGrant('drive', 'old', {
        refreshToken: 'dr',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'drive');
      const rf = bodies.find((b) => b.get('grant_type') === 'refresh_token');
      assert.equal(rf?.get('client_secret'), 'shared-secret');
      assert.equal(rf?.get('client_id'), 'shared-cid');

      // An explicit per-connector secret still wins over the sibling.
      await store.configureApp('drive', 'shared-cid', 'drive-own-secret');
      bodies.length = 0;
      await store.storeGrant('drive', 'old2', {
        refreshToken: 'dr2',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'drive');
      assert.equal(
        bodies.find((b) => b.get('grant_type') === 'refresh_token')?.get('client_secret'),
        'drive-own-secret',
      );
      await store.configureApp('drive', 'shared-cid', '');

      // Different OAuth clients never share a secret.
      await store.configureApp('drive', 'different-cid');
      bodies.length = 0;
      await store.storeGrant('drive', 'old3', {
        refreshToken: 'dr3',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'drive');
      assert.equal(
        bodies.find((b) => b.get('grant_type') === 'refresh_token')?.get('client_secret'),
        null,
      );

      // The secret never reaches the renderer state model.
      assert.ok(!JSON.stringify(await store.list()).includes('shared-secret'));
      // Gmail's own grant + secret are untouched — separate connector keys.
      await store.storeGrant('gmail', 'g-old', {
        refreshToken: 'gr',
        expiresAt: Date.now() - 60_000,
      });
      bodies.length = 0;
      await waitForProbe(store, 'gmail');
      const grf = bodies.find((b) => b.get('grant_type') === 'refresh_token');
      assert.equal(grf?.get('client_secret'), 'shared-secret');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('older profiles lose only unsafe refresh diagnostics, including when no grant remains', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-privacy-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'plugin-config.json');
    const config = { clientIds: {}, verified: {}, futureField: { retain: true }, probeFailedAt: {
      gmail: { at: '2026-01-01', kind: 'auth', reason: 'invalid_grant: synthetic@example.invalid' },
      drive: { at: '2026-01-02', reason: 'custom-provider-value' },
    } };
    await writeFile(path, JSON.stringify(config));
    const store = new PluginStore(dir, createMemoryVault(), () => {}, stubFetch(() => { throw Error('unexpected request'); }),
      'os', absentLocalTool, undefined, undefined, {}, {isPackaged:true});
    await store.list();
    const disk = JSON.parse(await readFile(path, 'utf8'));
    config.probeFailedAt.gmail.reason = 'invalid_grant';
    config.probeFailedAt.drive.reason = 'provider_error';
    assert.deepEqual(disk, config);
  });

  it('a revoked grant surfaces needs-attention after refresh fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch((url) =>
        url.includes('/token')
          ? jsonResponse(
              {
                error: 'invalid_grant',
                error_description: 'synthetic@example.invalid with test-only refresh diagnostics',
              },
              400,
            )
          : jsonResponse({}, 401),
      ),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_DRIVE_CLIENT_ID: 'ms-cid' },
      { isPackaged: false },
    );
    try {
      await store.storeGrant('drive', 'old-access', {
        refreshToken: 'r1', scope: 'https://www.googleapis.com/auth/drive',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'drive');
      const state = (await store.list()).find((s) => s.id === 'drive')!;
      assert.equal(state.status, 'needs-attention');
      // The provider rejected the refresh — reconnect-required, not a
      // transient probe problem.
      assert.equal(state.attention, 'auth');
      assert.equal(state.attentionReason, 'invalid_grant');
      assert.doesNotMatch(JSON.stringify(state), /synthetic@example|refresh diagnostics/);
      assert.doesNotMatch(await readFile(join(dir, 'plugin-config.json'), 'utf8'), /synthetic@example|refresh diagnostics/);
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a transport probe failure surfaces needs-attention as recoverable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    // Token endpoint refreshes fine; the identity endpoint is unreachable —
    // a network failure must be reported as transient, never as reconnect.
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch((url) => {
        if (url.includes('/token'))
          return jsonResponse({ access_token: 'fresh', expires_in: 3600 });
        throw new Error('ECONNRESET');
      }),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_DRIVE_CLIENT_ID: 'ms-cid' },
      { isPackaged: false },
    );
    try {
      await store.storeGrant('drive', 'old-access', {
        refreshToken: 'r1', scope: 'https://www.googleapis.com/auth/drive',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'drive');
      const state = (await store.list()).find((s) => s.id === 'drive')!;
      assert.equal(state.status, 'needs-attention');
      assert.equal(state.attention, 'probe');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a fresh grant clears a stale needs-attention (successful OAuth callback recovers)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    // First probe fails (dead grant), then the OAuth callback's storeGrant
    // replaces the credential and the connector must reach Connected —
    // never strand a successful reconnect on a stale failure record.
    let phase: 'fail' | 'ok' = 'fail';
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch((url) => {
        if (url.includes('/token')) {
          if (phase === 'fail') return jsonResponse({ error: 'invalid_grant' }, 400);
          return jsonResponse({ access_token: 'fresh', expires_in: 3600 });
        }
        if (phase === 'fail') return jsonResponse({}, 401);
        return jsonResponse({ user: { displayName: 'Ada', emailAddress: 'a@x.com' } });
      }),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_DRIVE_CLIENT_ID: 'ms-cid' },
      { isPackaged: false },
    );
    try {
      await store.storeGrant('drive', 'old-access', {
        refreshToken: 'r1', scope: 'https://www.googleapis.com/auth/drive',
        expiresAt: Date.now() - 60_000,
      });
      await waitForProbe(store, 'drive');
      let state = (await store.list()).find((s) => s.id === 'drive')!;
      assert.equal(state.status, 'needs-attention');
      assert.equal(state.attention, 'auth');

      // OAuth callback success → storeGrant → stale failure cleared → probe.
      phase = 'ok';
      await store.storeGrant('drive', 'new-access', {
        refreshToken: 'r2',
        expiresAt: Date.now() + 3600_000,
      });
      await waitForProbe(store, 'drive');
      state = (await store.list()).find((s) => s.id === 'drive')!;
      assert.equal(state.status, 'connected');
      assert.equal(state.attention, undefined);
      assert.equal(state.accountLabel, 'Ada');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('plugin secrets + hybrid excel', () => {
  it('no credential material leaks into the renderer state model', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch(() => jsonResponse({ user: { displayName: 'Ada' } })),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_DRIVE_CLIENT_ID: 'ms-cid' },
      { isPackaged: false },
    );
    try {
      await store.storeGrant('drive', 'secret-access-value', {
        refreshToken: 'secret-refresh-value',
      });
      await waitForProbe(store, 'drive');
      const states = await store.list();
      const serialized = JSON.stringify(states);
      assert.ok(!serialized.includes('secret-access-value'));
      assert.ok(!serialized.includes('secret-refresh-value'));
      assert.ok(!/refresh_token|access_token|client_secret/.test(serialized));
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('excel is hybrid: local desktop detection without OAuth, cloud grant independent', async () => {
    const fetches: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const spawned: { exe: string; argv: string[] }[] = [];
    const fakeSpawn = ((_exe: string, argv: string[]) => {
      spawned.push({ exe: _exe, argv });
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill(): void;
        unref(): void;
        exitCode: number | null;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => undefined;
      child.unref = () => undefined;
      child.exitCode = null;
      return child;
    }) as unknown as typeof spawn;
    const store = new PluginStore(
      dir,
      createMemoryVault(),
      () => {},
      stubFetch(url => { fetches.push(url); return jsonResponse({}); }),
      'session',
      ((spec: { executables: readonly string[] }) =>
        spec.executables.includes('excel.exe')
          ? {
              installed: true,
              exe: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE',
            }
          : { installed: false }) as never,
      fakeSpawn,
      undefined,
      {},
      { isPackaged: false },
    );
    try {
      const excel = (await store.list()).find((s) => s.id === 'excel')!;
      assert.equal(excel.kind, 'cloud');
      assert.equal(excel.localDesktop?.installed, true);
      assert.deepEqual(excel.localTools, ['open_workbook']);
      // Local desktop use requires no credential and no cloud grant.
      const det = await store.localDetection('excel');
      assert.equal(det.installed, true);
      await store.localAction('excel', 'open_workbook', { path: 'D:\\b.xlsx' });
      assert.equal(spawned.length, 1);
      assert.equal(
        spawned[0].exe,
        'C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE',
      );
      assert.deepEqual(spawned[0].argv, ['D:\\b.xlsx']);
      // Cloud side stays scope-independent.
      assert.equal(excel.status, 'deferred');
      await assert.rejects(store.readTool('excel', 'workbooks_list', {}), /PLUGIN_DEFERRED/);
      assert.deepEqual(fetches, []);
      assert.equal(excel.oauth, true);
      assert.equal(excel.authMethod, 'device');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('drive write tools, clauses and scope gate', () => {
  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
  const READ_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
  interface Seen { url: string; method: string; headers: Record<string, string>; body: string }
  async function driveFixture(scope: string, onRequest?: (s: Seen) => Response | null) {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const seen: Seen[] = [];
    const vault = createMemoryVault();
    const store = new PluginStore(
      dir,
      vault,
      () => {},
      stubFetch((url, init) => {
        const u = String(url);
        if (u === 'https://www.googleapis.com/drive/v3/about?fields=user')
          return jsonResponse({ user: { displayName: 'Ada Drive', emailAddress: 'ada@x.com' } });
        if (u.includes('/export?mimeType=')) return new Response('exported document text', { status: 200 });
        seen.push({
          url: u,
          method: String(init.method ?? 'GET'),
          headers: (init.headers ?? {}) as Record<string, string>,
          body: typeof init.body === 'string' ? init.body : init.body instanceof Buffer ? init.body.toString('utf8') : '',
        });
        const custom = onRequest?.(seen[seen.length - 1]!);
        if (custom != null) return custom;
        if (u.includes('alt=media')) return new Response('downloaded text body', { status: 200 });
        if ((init.method ?? 'GET') === 'DELETE') return new Response(null, { status: 204 });
        return jsonResponse({ id: 'new-file-id', name: 'Doc', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/d/x' });
      }),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      {},
      { isPackaged: false },
    );
    await store.storeGrant('drive', 'drive-access', { refreshToken: 'dr', expiresAt: Date.now() + 3_600_000, scope });
    await waitForProbe(store, 'drive');
    return { store, seen, dir, vault };
  }

  it('a drive.readonly grant cannot stage any write tool', async () => {
    const { store, seen, dir } = await driveFixture(READ_SCOPE);
    try {
      for (const [tool, args] of [
        ['folder_create', { name: 'x' }],
        ['file_delete', { fileId: 'f1' }],
        ['file_trash', { fileId: 'f1' }],
        ['doc_append', { fileId: 'f1', content: 't' }],
      ] as const) {
        await assert.rejects(
          store.requestWrite('drive', tool, 's', args),
          /PLUGIN_SCOPE_INSUFFICIENT/,
          tool,
        );
      }
      assert.equal(seen.length, 0, 'no provider call may fire under a read-only grant');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('files_search composes the q filter from bounded args only', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE);
    try {
      await store.readTool('drive', 'files_search', {
        query: 'محاضرة ثالثة',
        mime: 'application/pdf',
        folder: 'fld9',
        after: '2026-01-01T00:00:00Z',
        owner: 'ada@x.com',
        orderBy: 'modifiedTime desc',
      });
      const req = seen.find((s) => s.url.includes('/drive/v3/files?'))!;
      const q = new URL(req.url).searchParams.get('q')!;
      assert.equal(q, "name contains 'محاضرة ثالثة' and trashed=false and mimeType='application/pdf' and 'fld9' in parents and modifiedTime>='2026-01-01T00:00:00Z' and 'ada@x.com' in owners");
      assert.equal(new URL(req.url).searchParams.get('orderBy'), 'modifiedTime desc');
      // A quote-bearing query can never escape the contains clause.
      await assert.rejects(
        store.readTool('drive', 'files_search', { query: "x' or trashed=true or name contains 'y" }),
        /PLUGIN_ARG_PATTERN/,
      );
      // Unknown args are refused before any call.
      await assert.rejects(store.readTool('drive', 'files_search', { query: 'a', q: 'b' }), /PLUGIN_UNKNOWN_ARG/);
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('files_list optional slots drop cleanly; folder composes a parents clause', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE);
    try {
      await store.readTool('drive', 'files_list', { pageSize: 5 });
      let u = new URL(seen[seen.length - 1]!.url);
      assert.equal(u.searchParams.get('q'), 'trashed=false');
      assert.equal(u.searchParams.get('orderBy'), null);
      assert.equal(u.searchParams.get('pageToken'), null);
      await store.readTool('drive', 'files_list', { folder: 'fld-1', pageToken: 'tok_a', orderBy: 'name' });
      u = new URL(seen[seen.length - 1]!.url);
      assert.equal(u.searchParams.get('q'), "trashed=false and 'fld-1' in parents");
      assert.equal(u.searchParams.get('pageToken'), 'tok_a');
      assert.equal(u.searchParams.get('orderBy'), 'name');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('folder/file create, rename, move, trash, restore, and permanent delete execute after approval', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE);
    try {
      const run = async (tool: string, args: Record<string, unknown>) => {
        const card = await store.requestWrite('drive', tool, 'test write', args);
        return store.decide(card.approvalId, 'approve');
      };
      const created = await run('folder_create', { name: 'Lectures', parent: 'p1' });
      assert.equal(created.status, 'executed');
      assert.deepEqual(JSON.parse(seen[seen.length - 1]!.body), { name: 'Lectures', mimeType: 'application/vnd.google-apps.folder', parents: ['p1'] });
      await run('file_create', { name: 'Doc', mime: 'application/vnd.google-apps.document' });
      assert.deepEqual(JSON.parse(seen[seen.length - 1]!.body), { name: 'Doc', mimeType: 'application/vnd.google-apps.document' });
      await run('file_rename', { fileId: 'f1', name: 'Renamed' });
      assert.equal(seen[seen.length - 1]!.method, 'PATCH');
      assert.deepEqual(JSON.parse(seen[seen.length - 1]!.body), { name: 'Renamed' });
      await run('file_move', { fileId: 'f1', to: 'fld2', from: 'root' });
      assert.ok(seen[seen.length - 1]!.url.includes('addParents=fld2&removeParents=root'));
      await run('file_trash', { fileId: 'f1' });
      assert.deepEqual(JSON.parse(seen[seen.length - 1]!.body), { trashed: true });
      await run('file_restore', { fileId: 'f1' });
      assert.deepEqual(JSON.parse(seen[seen.length - 1]!.body), { trashed: false });
      // Permanent delete is destructive: first approval stages a second,
      // explicitly marked confirmation card — nothing is sent yet.
      const first = await run('file_delete', { fileId: 'f1' });
      assert.equal(first.status, 'confirm');
      assert.ok(!seen.some((s) => s.method === 'DELETE'), 'single approval must not delete');
      assert.equal((await store.decide(first.confirmCard!.approvalId, 'approve')).status, 'executed');
      assert.equal(seen[seen.length - 1]!.method, 'DELETE');
      // Denial never reaches the provider.
      const card = await store.requestWrite('drive', 'file_delete', 'deny me', { fileId: 'f9' });
      assert.equal((await store.decide(card.approvalId, 'deny')).status, 'denied');
      assert.ok(!seen.some((s) => s.url.includes('/files/f9')));
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('destructive two-stage confirmation: stage-2 deny performs no call; confirm cards carry the flag', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE);
    try {
      const card1 = await store.requestWrite('drive', 'file_delete', 'purge Report', { fileId: 'f7' });
      assert.equal(card1.confirm, undefined);
      const r1 = await store.decide(card1.approvalId, 'approve');
      assert.equal(r1.status, 'confirm');
      const card2 = r1.confirmCard!;
      assert.equal(card2.confirm, true);
      assert.ok(card2.summary.includes('FINAL CONFIRMATION'));
      assert.ok(card2.approvalId !== card1.approvalId, 'the second approval is a separate card');
      // The pending list surfaces the confirm card for the owner UI.
      assert.ok((await store.pendingApprovals()).some((c) => c.approvalId === card2.approvalId && c.confirm === true));
      assert.ok(!seen.some((s) => s.url.includes('/files/f7')), 'no request was sent');
      // Denying the second stage deletes nothing.
      assert.equal((await store.decide(card2.approvalId, 'deny')).status, 'denied');
      assert.ok(!seen.some((s) => s.url.includes('/files/f7')));
      // Approving stage-1 twice is impossible — the card is consumed.
      await assert.rejects(store.decide(card1.approvalId, 'approve'), /PLUGIN_UNKNOWN_APPROVAL/);
      // A full second pass: approve → confirm → executes exactly one DELETE.
      const c1 = await store.requestWrite('drive', 'file_delete', 'purge', { fileId: 'f8' });
      const r2 = await store.decide(c1.approvalId, 'approve');
      assert.equal((await store.decide(r2.confirmCard!.approvalId, 'approve')).status, 'executed');
      assert.equal(seen.filter((s) => s.url.includes('/files/f8')).length, 1);
      // Non-destructive writes stay single-stage.
      const c3 = await store.requestWrite('drive', 'file_trash', 'trash', { fileId: 'f9' });
      assert.equal((await store.decide(c3.approvalId, 'approve')).status, 'executed');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('Drive edited copy reads only after approval, verifies the bounded snapshot, then POSTs once with never-trimmed original bytes', async () => {
    const source = Buffer.from('\ufeffOriginal.  \r\n  \r\n');
    const base = {id:'f1',name:'one.txt',mimeType:'text/plain',version:'7',size:String(source.length),
      sha256Checksum:createHash('sha256').update(source).digest('hex'),trashed:false,capabilities:{canCopy:true,canDownload:true}};
    let mode = 'ok', metadataCalls = 0;
    const negative = ['stale','partial','invalid','oversize','copy-denied','download-denied','wrong-digest','no-version','wrong-name'];
    const {store,seen,dir} = await driveFixture(DRIVE_SCOPE, s => {
      const bytes = mode === 'invalid' ? Buffer.from([0xc3,0x28]) : source;
      if (s.url.includes('alt=media')) return new Response(mode==='partial' ? bytes.subarray(0,3) : bytes);
      if (s.method === 'GET' && s.url.includes('sha256Checksum')) {
        metadataCalls++;
        return jsonResponse({...base, ...(mode==='stale'&&metadataCalls===2?{version:'8'}:{}),
          size:mode==='oversize'?'40001':String(bytes.length),sha256Checksum:mode==='wrong-digest'?'0'.repeat(64):createHash('sha256').update(bytes).digest('hex'),
          ...(mode==='no-version'?{version:undefined}:{}), ...(mode==='wrong-name'?{name:'different'}:{}),
          capabilities:{canCopy:mode!=='copy-denied',canDownload:mode!=='download-denied'}});
      }
      return null;
    });
    try {
      const args = {fileId:'f1',sourceName:'one.txt',name:'two.txt',content:'More  '};
      const stage = () => store.requestWrite('drive','file_copy_append','Create named UTF-8 copy',args);
      const denied = await stage(); assert.equal((await store.decide(denied.approvalId,'deny')).status,'denied');
      const card = await stage();
      assert.equal(metadataCalls,0);
      assert.equal(JSON.stringify(card).includes('Original.'),false);
      assert.equal((await store.decide(card.approvalId,'approve')).status,'executed');
      const posts = () => seen.filter(s=>s.method==='POST'); assert.equal(posts().length,1);
      assert.equal(posts()[0]!.url,'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id');
      assert.ok(posts()[0]!.body.includes(source.toString('utf8')+'More  '+'\r\n--'));
      assert.equal(seen.some(s=>s.method==='PATCH'),false);
      for (const content of ['字'.repeat(7000), String.fromCharCode(0xd800)]) {
        const over = await store.requestWrite('drive','file_copy_append','Create', {...args,content});
        const result = await store.decide(over.approvalId,'approve');
        assert.equal(result.result,'PLUGIN_COPY_SOURCE_UNVERIFIED');
        assert.equal(posts().length,1);
      }
      for(mode of negative) {
        metadataCalls=0; const refused=await stage();
        const receipt=await store.decide(refused.approvalId,'approve');
        assert.equal(receipt.status,'failed',mode);
        assert.equal(receipt.result,'PLUGIN_COPY_SOURCE_UNVERIFIED',mode);
        assert.equal(posts().length,1,mode);
      }
    } finally {await store.forget('drive');await rm(dir,{recursive:true,force:true});}
  });

  it('doc_append posts a Docs batchUpdate; media update sends raw content with the arg content-type', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE);
    try {
      const run = async (tool: string, args: Record<string, unknown>) => {
        const card = await store.requestWrite('drive', tool, 'test write', args);
        return store.decide(card.approvalId, 'approve');
      };
      await run('doc_append', { fileId: 'd1', content: 'first line\nsecond "quoted"' });
      // Docs API lives on docs.googleapis.com — www.googleapis.com/docs/...
      // is not routed by Google and returns a bare 404 (PLUGIN_NOT_FOUND).
      assert.equal(seen[seen.length - 1]!.url, 'https://docs.googleapis.com/v1/documents/d1:batchUpdate');
      assert.deepEqual(JSON.parse(seen[seen.length - 1]!.body), { requests: [{ insertText: { text: 'first line\nsecond "quoted"', endOfSegmentLocation: {} } }] });
      await run('file_update_media', { fileId: 'd2', mime: 'text/markdown', content: '# Title\nbody' });
      assert.ok(seen[seen.length - 1]!.url.includes('/upload/drive/v3/files/d2?uploadType=media'));
      assert.equal(seen[seen.length - 1]!.headers['Content-Type'], 'text/markdown');
      assert.equal(seen[seen.length - 1]!.body, '# Title\nbody');
      await run('sheet_append', { fileId: 's1', range: 'Sheet1!A1', values: '[["a","b"],["c","d"]]' });
      assert.ok(seen[seen.length - 1]!.url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/s1/values/'));
      assert.deepEqual(JSON.parse(seen[seen.length - 1]!.body), { values: [['a', 'b'], ['c', 'd']] });
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('doc_append on a wrong document id reports PLUGIN_NOT_FOUND from the real provider 404', async () => {
    // Owner-live regression: a 404 from the Docs API must surface as
    // PLUGIN_NOT_FOUND on the receipt — not a bare 'failed'.
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE, () => new Response('{"error":{"code":404}}', { status: 404 }));
    try {
      const card = await store.requestWrite('drive', 'doc_append', 'append', { fileId: 'deleted-doc', content: 'x' });
      const r = await store.decide(card.approvalId, 'approve');
      assert.equal(r.status, 'failed');
      assert.equal(r.result, 'PLUGIN_NOT_FOUND');
      assert.ok(seen.some((s) => s.url === 'https://docs.googleapis.com/v1/documents/deleted-doc:batchUpdate'));
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('doc_append with the Docs API disabled reports PLUGIN_AUTH_REJECTED from the provider 403', async () => {
    const { store, dir } = await driveFixture(DRIVE_SCOPE, () => new Response('{"error":{"code":403,"status":"PERMISSION_DENIED"}}', { status: 403 }));
    try {
      const card = await store.requestWrite('drive', 'doc_append', 'append', { fileId: 'd1', content: 'x' });
      const r = await store.decide(card.approvalId, 'approve');
      assert.equal(r.status, 'failed');
      assert.equal(r.result, 'PLUGIN_AUTH_REJECTED');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a failed doc_append cannot be retried into a duplicate append — the approval is consumed', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE, () => new Response('{"error":{"code":500}}', { status: 500 }));
    try {
      const card = await store.requestWrite('drive', 'doc_append', 'append', { fileId: 'd1', content: 'MuxCode edit test successful' });
      const r = await store.decide(card.approvalId, 'approve');
      assert.equal(r.status, 'failed');
      assert.equal(r.result, 'PLUGIN_HTTP_500');
      const calls = seen.filter((s) => s.url.includes(':batchUpdate'));
      assert.equal(calls.length, 1, 'exactly one provider call');
      // Same approval id — already consumed; a retry must not re-send.
      await assert.rejects(store.decide(card.approvalId, 'approve'), /PLUGIN_UNKNOWN_APPROVAL/);
      assert.equal(seen.filter((s) => s.url.includes(':batchUpdate')).length, 1, 'no duplicate append on retry');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('missing tool and missing connector fail closed before any provider call', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE);
    try {
      await assert.rejects(store.requestWrite('drive', 'doc_append_typo', 's', { fileId: 'd1' }), /PLUGIN_UNKNOWN_TOOL/);
      await assert.rejects(store.requestWrite('nope' as never, 'doc_append', 's', {}), /PLUGIN_UNKNOWN_CONNECTOR/);
      assert.equal(seen.length, 0, 'zero provider traffic');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('file_upload sends a real bounded local file as multipart; vault paths are refused', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE);
    const outside = await mkdtemp(join(tmpdir(), 'mux-upload-src-'));
    try {
      const { writeFile, mkdir } = await import('node:fs/promises');
      const tmp = join(outside, 'up.txt');
      await writeFile(tmp, 'upload me ãräbïc', 'utf8');
      const card = await store.requestWrite('drive', 'file_upload', 'upload it', { path: tmp, name: 'Up.txt', parent: 'fld9' });
      assert.equal((await store.decide(card.approvalId, 'approve')).status, 'executed');
      const last = seen[seen.length - 1]!;
      assert.ok(last.headers['Content-Type']?.startsWith('multipart/related; boundary='));
      assert.ok(last.body.includes('"name":"Up.txt"') && last.body.includes('"parents":["fld9"]'));
      assert.ok(last.body.includes('upload me ãräbïc'));
      // A path inside the connector root (vault/secrets) can never upload.
      const secretDir = join(dir, 'plugin-secrets');
      await mkdir(secretDir, { recursive: true });
      const secretFile = join(secretDir, 'drive.bin');
      await writeFile(secretFile, 'x', 'utf8');
      await assert.rejects(
        store.requestWrite('drive', 'file_upload', 's', { path: secretFile, name: 'x' }),
        /PLUGIN_LOCAL_FILE_DENIED/,
      );
      await assert.rejects(
        store.requestWrite('drive', 'file_upload', 's', { path: join(outside, 'nope.txt'), name: 'x' }),
        /PLUGIN_LOCAL_FILE_MISSING/,
      );
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('write tools stay unreachable through the read path and reads unreachable through the write path', async () => {
    const { store, dir } = await driveFixture(DRIVE_SCOPE);
    try {
      await assert.rejects(store.readTool('drive', 'file_delete', { fileId: 'f1' }), /PLUGIN_WRITE_REQUIRES_APPROVAL/);
      await assert.rejects(store.requestWrite('drive', 'files_list', 's', {}), /PLUGIN_READ_TOOL/);
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a silent credential/grant change between staging and approval fails closed — zero API calls', async () => {
    const { store, seen, dir, vault } = await driveFixture(DRIVE_SCOPE);
    const swap = (accessToken: string, scope = DRIVE_SCOPE) =>
      vault.store('drive', JSON.stringify({ v: 1, kind: 'oauth', access_token: accessToken, refresh_token: 'dr', expires_at: Date.now() + 3_600_000, scope }));
    try {
      // A rotated access token (what a refresh writes) invalidates the card.
      const card = await store.requestWrite('drive', 'file_rename', 'rename', { fileId: 'f1', name: 'x' });
      await swap('rotated-access');
      const r = await store.decide(card.approvalId, 'approve');
      assert.equal(r.status, 'failed');
      assert.equal(r.result, 'PLUGIN_STALE_AUTHORITY');
      assert.ok(!seen.some((s) => s.url.includes('/files/f1')), 'no provider call on stale authority');
      // A narrowed grant (write scope revoked) is equally stale.
      const card2 = await store.requestWrite('drive', 'file_rename', 'rename', { fileId: 'f2', name: 'x' });
      await swap('live-access', READ_SCOPE);
      const r2 = await store.decide(card2.approvalId, 'approve');
      assert.equal(r2.status, 'failed');
      assert.ok(!seen.some((s) => s.url.includes('/files/f2')));
      // Full revocation: the vault entry disappears under the card.
      await swap('live-access');
      const card3 = await store.requestWrite('drive', 'file_rename', 'rename', { fileId: 'f3', name: 'x' });
      await vault.remove('drive');
      const r3 = await store.decide(card3.approvalId, 'approve');
      assert.equal(r3.status, 'failed');
      assert.ok(!seen.some((s) => s.url.includes('/files/f3')));
      // An untouched card still executes — the gate is not over-broad.
      await swap('live-access');
      const card4 = await store.requestWrite('drive', 'file_rename', 'rename', { fileId: 'f4', name: 'x' });
      assert.equal((await store.decide(card4.approvalId, 'approve')).status, 'executed');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('permanent delete fails closed at BOTH stages on stale authority — zero DELETE requests', async () => {
    const { store, seen, dir, vault } = await driveFixture(DRIVE_SCOPE);
    const swap = (accessToken: string) =>
      vault.store('drive', JSON.stringify({ v: 1, kind: 'oauth', access_token: accessToken, refresh_token: 'dr', expires_at: Date.now() + 3_600_000, scope: DRIVE_SCOPE }));
    try {
      // Swap before stage-1: no confirm card is even staged.
      const c1 = await store.requestWrite('drive', 'file_delete', 'purge', { fileId: 'f8' });
      await swap('rotated-1');
      const r1 = await store.decide(c1.approvalId, 'approve');
      assert.equal(r1.status, 'failed');
      assert.equal(r1.confirmCard, undefined, 'no second card staged on stale authority');
      assert.ok(!seen.some((s) => s.url.includes('/files/f8')));
      // Swap between stage-1 and stage-2: the confirm approval fails closed.
      const c2 = await store.requestWrite('drive', 'file_delete', 'purge', { fileId: 'f9' });
      const first = await store.decide(c2.approvalId, 'approve');
      assert.equal(first.status, 'confirm');
      await swap('rotated-2');
      const r2 = await store.decide(first.confirmCard!.approvalId, 'approve');
      assert.equal(r2.status, 'failed');
      assert.equal(r2.result, 'PLUGIN_STALE_AUTHORITY');
      assert.ok(!seen.some((s) => s.method === 'DELETE'), 'zero DELETE requests on stale authority');
      // Untouched two-stage flow still completes.
      const c3 = await store.requestWrite('drive', 'file_delete', 'purge', { fileId: 'f10' });
      const ok1 = await store.decide(c3.approvalId, 'approve');
      assert.equal((await store.decide(ok1.confirmCard!.approvalId, 'approve')).status, 'executed');
      assert.equal(seen.filter((s) => s.method === 'DELETE').length, 1);
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('requestWrite stages only — zero provider traffic until a human decides', async () => {
    const { store, seen, dir } = await driveFixture(DRIVE_SCOPE);
    try {
      const renameCard = await store.requestWrite('drive', 'file_rename', 'rename', { fileId: 'f1', name: 'x' });
      assert.equal(seen.length, 0, 'a staged card must not reach the provider');
      assert.equal((await store.decide(renameCard.approvalId, 'deny')).status, 'denied');
      const card = await store.requestWrite('drive', 'file_delete', 'purge', { fileId: 'f2' });
      assert.equal(seen.length, 0, 'staging the destructive card sends nothing');
      const r = await store.decide(card.approvalId, 'approve');
      assert.equal(seen.length, 0, 'stage-1 approval stages only the confirm card');
      await store.decide(r.confirmCard!.approvalId, 'deny');
      assert.equal(seen.length, 0, 'denial at stage-2 still sends nothing');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a grant that refreshes during requestWrite staging still executes — the card is stamped post-refresh', async () => {
    // Regression (owner-live): requestWrite snapshotted the vault BEFORE
    // accessToken() — the lazy refresh rewrote the envelope underneath, so the
    // card was born stale and decide() failed PLUGIN_STALE_AUTHORITY with zero
    // provider traffic (an empty "MuxCode Write Test 2" was never created).
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const seen: { url: string; method: string; body: string; headers: Record<string, string> }[] = [];
    const vault = createMemoryVault();
    const store = new PluginStore(
      dir,
      vault,
      () => {},
      stubFetch((url, init) => {
        const u = String(url);
        if (u === 'https://oauth2.googleapis.com/token')
          return jsonResponse({ access_token: 'refreshed-access', expires_in: 3600, scope: DRIVE_SCOPE });
        if (u === 'https://www.googleapis.com/drive/v3/about?fields=user')
          return jsonResponse({ user: { displayName: 'Ada Drive', emailAddress: 'ada@x.com' } });
        seen.push({
          url: u,
          method: String(init.method ?? 'GET'),
          body: typeof init.body === 'string' ? init.body : '',
          headers: (init.headers ?? {}) as Record<string, string>,
        });
        return jsonResponse({ id: 'created-id', name: 'Doc', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/d/y' });
      }),
      'session',
      absentLocalTool,
      undefined,
      undefined,
      { MUXCODE_GOOGLE_CLIENT_ID: 'google-cid' },
      { isPackaged: false },
    );
    try {
      // Fresh grant probes clean — then the envelope ages past expiry (as it
      // did for the owner: connected 15:45Z, write turn 20:20Z). requestWrite
      // must resolve the token (firing the refresh) BEFORE stamping authority.
      await store.storeGrant('drive', 'fresh-access', {
        refreshToken: 'dr',
        expiresAt: Date.now() + 3_600_000,
        scope: DRIVE_SCOPE,
      });
      await waitForProbe(store, 'drive');
      await vault.store('drive', JSON.stringify({
        v: 1, kind: 'oauth', access_token: 'expired-access', refresh_token: 'dr',
        expires_at: Date.now() - 60_000, scope: DRIVE_SCOPE,
      }));
      const card = await store.requestWrite('drive', 'file_create', 'create doc', { name: 'MuxCode Write Test 2', mime: 'application/vnd.google-apps.document' });
      const r = await store.decide(card.approvalId, 'approve');
      assert.equal(r.status, 'executed');
      const posts = seen.filter((s) => s.method === 'POST' && s.url.includes('/drive/v3/files'));
      assert.equal(posts.length, 1);
      assert.equal(posts[0]!.headers.Authorization, 'Bearer refreshed-access');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('failed provider writes surface the sanitized PLUGIN_* reason, not a bare failed', async () => {
    const { store, dir } = await driveFixture(DRIVE_SCOPE, () => new Response(JSON.stringify({ error: 'bad request' }), { status: 400 }));
    try {
      const card = await store.requestWrite('drive', 'file_rename', 'rename', { fileId: 'f1', name: 'x' });
      const r = await store.decide(card.approvalId, 'approve');
      assert.equal(r.status, 'failed');
      assert.equal(r.result, 'PLUGIN_HTTP_400');
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('provider-neutral contract: every cloud write tool declares an operation category and scope gate', () => {
    // The shared capability contract — any future connector inherits the same
    // requirements without per-plugin plumbing. A write tool missing `op`
    // would be refused by tiered surfaces (fail-closed) and invisible to audit
    // classification; missing `scopes` on an enveloped connector would stage
    // without an OAuth-scope check.
    const oauthEnveloped = new Set(['drive', 'gmail', 'outlook', 'onedrive', 'excel', 'gitlab', 'dropbox']);
    for (const connector of PLUGIN_CONNECTORS) {
      if (connector.kind !== 'cloud') continue;
      for (const tool of connector.modelTools) {
        if (tool.readOnly === false) {
          assert.ok(tool.op !== undefined, `${connector.id}.${tool.name} write tool missing operation category`);
          if (oauthEnveloped.has(connector.id)) {
            // Scope declaration is required only where envelope scopes exist;
            // GitHub/GitLab/Linear/Dropbox raw-or-app tokens enforce server-side.
            if (connector.id === 'drive') assert.ok(tool.scopes !== undefined && tool.scopes.length > 0, `${connector.id}.${tool.name} missing scope gate`);
          }
        } else {
          assert.equal(tool.op, undefined, `${connector.id}.${tool.name} read tool must not carry a write op`);
        }
      }
    }
    // Personal tier mapping derives from this contract — pin the drive set.
    const drive = PLUGIN_CONNECTORS.find((c) => c.id === 'drive')!;
    const opOf = (n: string) => drive.modelTools.find((t) => t.name === n)!.op;
    for (const [tool, op] of [
      ['folder_create', 'create'], ['file_create', 'create'], ['file_copy', 'create'], ['file_upload', 'create'],
      ['file_rename', 'edit'], ['file_move', 'edit'], ['file_update_media', 'edit'], ['doc_append', 'edit'], ['sheet_append', 'edit'],
      ['file_trash', 'trash'], ['file_restore', 'trash'], ['file_delete', 'delete'],
    ] as const) assert.equal(opOf(tool), op, `drive.${tool}`);
  });

  it('shared write audit records decided outcomes across statuses with op classification', async () => {
    const { store, seen, dir, vault } = await driveFixture(DRIVE_SCOPE);
    try {
      // executed
      const c1 = await store.requestWrite('drive', 'file_rename', 'Rename report', { fileId: 'f1', name: 'x' });
      const r1 = await store.decide(c1.approvalId, 'approve');
      assert.equal(r1.status, 'executed');
      // denied
      const c2 = await store.requestWrite('drive', 'file_trash', 'Trash draft', { fileId: 'f2' });
      await store.decide(c2.approvalId, 'deny');
      // confirm-staged (destructive stage-1)
      const c3 = await store.requestWrite('drive', 'file_delete', 'Purge old backup', { fileId: 'f3' });
      const r3 = await store.decide(c3.approvalId, 'approve');
      assert.equal(r3.status, 'confirm');
      // failed (stale authority)
      const c4 = await store.requestWrite('drive', 'file_move', 'Move deck', { fileId: 'f4', to: 'fld9', from: 'fld1' });
      await vault.store('drive', JSON.stringify({ v: 1, kind: 'oauth', access_token: 'rotated', refresh_token: 'dr', expires_at: Date.now() + 3_600_000, scope: DRIVE_SCOPE }));
      const r4 = await store.decide(c4.approvalId, 'approve');
      assert.equal(r4.status, 'failed');

      const entries = await store.writeAudit();
      const mine = entries.slice(-4);
      assert.equal(mine.length, 4);
      assert.deepEqual(mine.map((e) => e.status), ['executed', 'denied', 'confirm-staged', 'failed']);
      assert.deepEqual(mine.map((e) => e.op), ['edit', 'trash', 'delete', 'edit']);
      assert.equal(mine[3]!.code, 'PLUGIN_STALE_AUTHORITY');
      assert.equal(mine[0]!.summary, 'Rename report');
      assert.equal(mine[0]!.tool, 'file_rename');
      for (const e of mine) {
        assert.equal(e.connectorId, 'drive');
        assert.ok(!JSON.stringify(e).includes('access'), 'audit never records credential material');
      }
    } finally {
      await store.forget('drive');
      await rm(dir, { recursive: true, force: true });
    }
  });
});

