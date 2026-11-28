import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { registerPluginIpc } from './ipc.js';
import { PluginStore, type PluginWriteCard, type PluginWriteReceipt } from './store.js';
import { createMemoryVault } from './vault.js';

const driveScope = 'https://www.googleapis.com/auth/drive';
const syntheticToken = 'synthetic-rel004-plugin-access';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});

async function fixture(t: TestContext, host?: { isPackaged: boolean }, options: { failedProbe?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'mux-rel004-plugin-'));
  const vault = createMemoryVault();
  const calls: { url: string; method: string }[] = [];
  const fakeFetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? 'GET';
    calls.push({ url, method });
    if (method === 'GET' && url === 'https://www.googleapis.com/drive/v3/about?fields=user') {
      return options.failedProbe ? json({}, 503) : json({ user: { displayName: 'Synthetic REL004 account' } });
    }
    if (method === 'GET' && url.startsWith('https://www.googleapis.com/drive/v3/files?')) return json({ files: [] });
    if (method === 'POST' && url === 'https://www.googleapis.com/drive/v3/files') return json({ id: 'synthetic-folder' });
    throw new Error('UNEXPECTED_SYNTHETIC_FETCH');
  }) as typeof fetch;
  const store = new PluginStore(
    dir, vault, () => {}, fakeFetch, 'session',
    () => ({ installed: false }),
    (() => { throw new Error('UNEXPECTED_SYNTHETIC_SPAWN'); }) as never,
    () => { throw new Error('UNEXPECTED_SYNTHETIC_BROWSER'); },
    { MUXCODE_PLUGIN_DEV: '1', MUXCODE_DRIVE_CLIENT_ID: 'synthetic-client' },
    host,
  );
  type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
  const handlers = new Map<string, Handler>();
  const sender = {} as IpcMainInvokeEvent;
  registerPluginIpc({ handle: (channel, handler) => { handlers.set(channel, handler); } }, store, event => event === sender);
  const invoke = async (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    assert.ok(handler, `registered channel ${channel}`);
    return handler(sender, ...args);
  };
  t.after(async () => {
    for (const card of store.pendingApprovals()) await store.decide(card.approvalId, 'deny');
    await store.forget('drive');
    const target = resolve(dir), parent = resolve(tmpdir()) + sep;
    assert.ok(target.startsWith(parent) && basename(target).startsWith('mux-rel004-plugin-'), 'cleanup stays inside the synthetic fixture root');
    await rm(target, { recursive: true, force: true });
  });
  return { dir, vault, store, calls, handlers, invoke };
}

async function settledDrive(store: PluginStore) {
  for (let attempt = 0; attempt < 500; attempt++) {
    const state = (await store.list()).find(item => item.id === 'drive');
    assert.ok(state);
    if (state.status !== 'verifying' && state.status !== 'verification-pending') return state;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Synthetic identity probe did not settle');
}

for (const [name, host] of [
  ['packaged', { isPackaged: true }],
  ['unspecified deployment', undefined],
] as const) test(`${name}: env override cannot enable developer IPC`, async t => {
  const f = await fixture(t, host);
  assert.deepEqual(await f.invoke('plugin:vault'), { persistent: false, dev: false });
  await assert.rejects(f.invoke('plugin:configure', 'drive', 'synthetic-registration'), /PLUGIN_DEV_CONTROLS_DISABLED/);
  await assert.rejects(f.invoke('plugin:storeToken', 'drive', syntheticToken), /PLUGIN_DEV_CONTROLS_DISABLED/);
  assert.equal(await f.vault.retrieve('drive'), null);
  assert.deepEqual(await readdir(f.dir), [], 'denied calls do not persist a registration or credential');
  assert.deepEqual(f.calls, [], 'denied calls do not probe or send anything');
});

test('ordinary unpackaged DEV keeps developer controls and argument validation', async t => {
  const f = await fixture(t, { isPackaged: false });
  assert.deepEqual(await f.invoke('plugin:vault'), { persistent: false, dev: true });
  await f.invoke('plugin:configure', 'drive', 'synthetic-registration');
  await f.invoke('plugin:storeToken', 'drive', syntheticToken);
  assert.equal((await settledDrive(f.store)).status, 'connected');
  assert.equal(await f.vault.retrieve('drive'), syntheticToken);
  await assert.rejects(f.invoke('plugin:configure', 'github', 'synthetic-registration'), /PLUGIN_BRIDGED_CONNECTOR/);
  await assert.rejects(f.invoke('plugin:storeToken', 'drive', ''), /PLUGIN_SECRET_DENIED/);
  await assert.rejects(f.invoke('plugin:storeToken', 'unknown', syntheticToken), /PLUGIN_UNKNOWN_CONNECTOR/);
});

test('sender validation still precedes developer IPC in both deployment modes', async t => {
  for (const isPackaged of [true, false]) {
    const f = await fixture(t, { isPackaged });
    for (const channel of ['plugin:vault', 'plugin:configure', 'plugin:storeToken', 'plugin:forget']) {
      await assert.rejects(
        Promise.resolve().then(() => f.handlers.get(channel)!({} as IpcMainInvokeEvent, 'drive', syntheticToken)),
        /IPC_SENDER/,
      );
    }
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await readdir(f.dir), []);
  }
});

test('packaged normal grants, reads, approvals and disconnect remain available', async t => {
  const f = await fixture(t, { isPackaged: true });
  // This is the shared MAIN callback used by an authorized OAuth flow, not
  // the manual-token IPC route. Every response below is local and synthetic.
  await f.store.storeGrant('drive', syntheticToken, { scope: driveScope, expiresAt: Date.now() + 3_600_000 });
  const state = await settledDrive(f.store);
  assert.equal(state.status, 'connected');
  assert.equal(state.accountLabel, 'Synthetic REL004 account');
  assert.deepEqual(await f.store.readTool('drive', 'files_list', {}), { data: { files: [] }, truncated: false });
  assert.deepEqual(await f.invoke('plugin:redetect', 'vscode'), { installed: false });

  const writes = () => f.calls.filter(call => call.method === 'POST').length;
  const denied = await f.invoke('plugin:proposeWrite', 'drive', 'folder_create', 'Synthetic denied folder', { name: 'Synthetic denied' }) as PluginWriteCard;
  assert.equal(writes(), 0);
  assert.equal((await f.invoke('plugin:decide', denied.approvalId, 'deny') as PluginWriteReceipt).status, 'denied');
  assert.equal(writes(), 0);
  const approved = await f.invoke('plugin:proposeWrite', 'drive', 'folder_create', 'Synthetic approved folder', { name: 'Synthetic approved' }) as PluginWriteCard;
  assert.equal(writes(), 0, 'staging does not execute a write');
  assert.equal((await f.invoke('plugin:decide', approved.approvalId, 'approve') as PluginWriteReceipt).status, 'executed');
  assert.equal(writes(), 1);
  await assert.rejects(f.invoke('plugin:decide', approved.approvalId, 'approve'), /PLUGIN_UNKNOWN_APPROVAL/);
  const audit = await f.store.writeAudit();
  assert.deepEqual(audit.map(entry => entry.status), ['denied', 'executed']);
  assert.ok(audit.every(entry => entry.connectorId === 'drive' && entry.tool === 'folder_create' && entry.op === 'create'));
  assert.ok(!JSON.stringify(audit).includes(syntheticToken), 'receipts omit synthetic credential material');

  await f.invoke('plugin:forget', 'drive');
  assert.equal(await f.vault.retrieve('drive'), null);
  await assert.rejects(f.store.readTool('drive', 'files_list', {}), /PLUGIN_NOT_CONFIGURED/);
});

test('packaged failed identity probe keeps honest status and developer denial provenance', async t => {
  const f = await fixture(t, { isPackaged: true }, { failedProbe: true });
  await f.store.storeGrant('drive', syntheticToken, { scope: driveScope, expiresAt: Date.now() + 3_600_000 });
  const state = await settledDrive(f.store);
  assert.equal(state.status, 'needs-attention');
  assert.equal(state.attention, 'probe');
  assert.equal(state.accountLabel, undefined);
  assert.equal(state.hasToken, true);
  await assert.rejects(f.invoke('plugin:storeToken', 'drive', 'synthetic-replacement'), /PLUGIN_DEV_CONTROLS_DISABLED/);
  const reported = await f.invoke('plugin:states');
  assert.ok(!JSON.stringify(reported).includes(syntheticToken));
  assert.deepEqual(await f.invoke('plugin:vault'), { persistent: false, dev: false });
});
