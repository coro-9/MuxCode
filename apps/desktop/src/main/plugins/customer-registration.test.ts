import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IpcMainInvokeEvent } from 'electron';
import { PluginStore } from './store.js';
import { registerPluginIpc } from './ipc.js';
import { publisherOAuth, requirePublisherOAuth } from './registration.js';
import { createMemoryVault } from './vault.js';

const clientId = '12345-synthetic.apps.googleusercontent.com';
const publicId = '0123456789abcdefabcd';
const json = (v: unknown) => new Response(JSON.stringify(v));
const sent = {} as IpcMainInvokeEvent;

test('separate packaged reviewer profile connects the three services with its registered publisher clients', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mux-plugin-customer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vault = createMemoryVault();
  const opened: string[] = [];
  const calls: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input), form = new URLSearchParams(String(init?.body ?? ''));
    calls.push(url);
    if (url === 'https://github.com/login/device/code') {
      assert.equal(form.get('client_id'), publicId);
      return json({ device_code: 'synthetic-device', user_code: 'TEST-CODE', verification_uri: 'https://github.com/login/device', interval: 1 });
    }
    if (url === 'https://github.com/login/oauth/access_token') return json({ access_token: 'synthetic-gh-grant' });
    if (url === 'https://api.github.com/user') return json({ login: 'fixture', id: 100 });
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.equal(form.get('client_id'), clientId);
      assert.equal(form.get('client_secret'), null);
      if (form.get('grant_type') === 'refresh_token') {
        assert.equal(form.get('refresh_token'),'synthetic-refresh');
        return json({access_token:'synthetic-renewed',expires_in:3600});
      }
      assert.ok(form.get('code_verifier'));
      return json({ access_token: 'synthetic-google-grant', refresh_token: 'synthetic-refresh', expires_in: 1 });
    }
    if (url === 'https://www.googleapis.com/drive/v3/about?fields=user') return json({user:{displayName:'Fixture',emailAddress:'fixture@example.invalid'}});
    if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/profile' || url === 'https://www.googleapis.com/gmail/v1/users/me/profile')
      return json({ emailAddress:'fixture@example.invalid' });
    throw Error('Unexpected request: ' + url);
  };
  // Memory-backed encrypted-vault stand-in, no ambient profile, account or environment.
  const store = new PluginStore(root, vault, () => {}, request, 'os', () => ({ installed:false }),
    undefined, url => { opened.push(url); }, { MUXCODE_GITHUB_CLIENT_ID:'dev-only', MUXCODE_GOOGLE_CLIENT_SECRET:'dev-only' },
    { isPackaged:true, googleWorkspaceAccess:'reviewer-consent', publisherClients:requirePublisherOAuth({ githubClientId:publicId, googleDesktopClientId:clientId }) });
  const handlers = new Map<string,(e: IpcMainInvokeEvent, ...args: unknown[])=>unknown>();
  registerPluginIpc({ handle:(c,f) => { handlers.set(c,f); } }, store, e => e === sent);
  const invoke = (c: string, ...args: unknown[]) => Promise.resolve(handlers.get(c)!(sent, ...args));
  const state = async (id: string) => (await store.list()).find(s => s.id === id)!;
  for (const id of ['github','drive','gmail'] as const) {
    assert.equal((await state(id)).status, 'setup-required');
    assert.equal(await vault.retrieve(id), null);
    try {
      await invoke('plugin:connectStart', id);
      const url = new URL(opened.at(-1)!);
      if (id !== 'github') {
        assert.equal(url.origin,'https://accounts.google.com');
        assert.equal(url.searchParams.get('client_id'),clientId);
        assert.equal(url.searchParams.get('code_challenge_method'),'S256');
        const cb = new URL(url.searchParams.get('redirect_uri')!);
        assert.equal(cb.hostname,'127.0.0.1');
        cb.searchParams.set('state',url.searchParams.get('state')!); cb.searchParams.set('code','test-code');
        assert.equal((await fetch(cb)).status,200);
      } else assert.equal(url.href, 'https://github.com/login/device');
      for (let i=0; i<200 && (await state(id)).status !== 'connected'; i++) {
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      const verified = await state(id);
      assert.equal(verified.status,'connected',id + ' verification returned ' + verified.status + ' (' + (verified.attention ?? '') + ')');
      assert.doesNotMatch(JSON.stringify(await state(id)), /synthetic-(client-secret|gh-grant|google-grant|refresh)/);
    } finally {
      await invoke('plugin:forget',id);
    }
    assert.equal(await vault.retrieve(id),null);
    assert.equal((await state(id)).status,'setup-required');
  }
  assert.equal(calls.filter(url=>url==='https://oauth2.googleapis.com/token').length,4,'both Google grants refreshed through the publisher client');
  await assert.rejects(invoke('plugin:storeToken','github','synthetic-personal-token'),/PLUGIN_DEV_CONTROLS_DISABLED/);
  await assert.rejects(invoke('plugin:configure','gmail','developer-client'), /PLUGIN_DEV_CONTROLS_DISABLED/);
});

test('missing publisher IDs cannot fall back to a developer environment or old profile', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mux-plugin-isolation-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  await writeFile(join(root,'plugin-config.json'), JSON.stringify({clientIds:{drive:{clientId},github:{clientId:publicId}}}));
  const vault = createMemoryVault();
  await vault.store('drivesecret','fixture-from-development');
  const store = new PluginStore(root, vault, () => {}, async () => { throw Error('unexpected network'); },
    'os', () => ({installed:false}), undefined, () => { throw Error('unexpected browser'); },
    {MUXCODE_GITHUB_CLIENT_ID:publicId,MUXCODE_GOOGLE_CLIENT_ID:clientId}, {isPackaged:true});
  for (const id of ['github','gmail','drive'] as const) {
    assert.equal((await store.list()).find(s => s.id === id)?.status, id === 'github' ? 'needs-app-registration' : 'web-access');
    await assert.rejects(store.connectStart(id), id === 'github' ? /PLUGIN_NEEDS_APP_REGISTRATION/ : /PLUGIN_WORKSPACE_WEB_ONLY/);
  }
});

test('standalone MCP-style helper ignores development variables and stored registration without a host', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mux-plugin-mcp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'plugin-config.json'), JSON.stringify({clientIds:{gmail:{clientId},github:{clientId:publicId}}}));
  const vault = createMemoryVault();
  const store = new PluginStore(root, vault, () => {}, async () => { throw Error('unexpected network'); },
    'session', () => ({installed:false}), undefined, undefined, {MUXCODE_GOOGLE_CLIENT_ID:clientId,MUXCODE_GITHUB_CLIENT_ID:publicId});
  assert.equal(store.devMode, false);
  for (const id of ['github', 'gmail', 'drive'] as const) {
    const state = (await store.list()).find(s => s.id === id)!;
    assert.equal(state.clientIdConfigured, false);
    assert.equal(state.hasToken, false);
    await assert.rejects(store.connectStart(id), id === 'github' ? /PLUGIN_NEEDS_APP_REGISTRATION/ : /PLUGIN_WORKSPACE_WEB_ONLY/);
  }
});

test('only public publisher identifiers are accepted for shipping', () => {
  for (const value of [undefined, {}, {githubClientId:publicId}, {googleDesktopClientId:clientId},
    { githubClientId:publicId, googleDesktopClientId:clientId, clientSecret:'example' },
    { githubClientId:publicId, googleDesktopClientId:'https://example.invalid' }]) {
    assert.throws(()=>requirePublisherOAuth(value));
  }
  assert.deepEqual(publisherOAuth(undefined),{});
});
