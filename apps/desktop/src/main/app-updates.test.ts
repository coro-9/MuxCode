import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { generateKeyPairSync } from 'node:crypto';
import { updateFixture } from './app-updates.fixture.js';
import { AppUpdateController } from './app-updates.js';
import { readGitHubBytes } from './github-update-discovery.js';
import { installedUpdateBinding } from './installed-update-binding.js';
import { registerAppUpdateIpc } from './app-update-ipc.js';
import { secureIpc } from './providers/secure-ipc.js';
const current = () => true;
async function available(f = updateFixture()) { const s = await f.controller.check(current); assert.equal(s.state, 'verified-available'); if (s.state !== 'verified-available') throw Error('fixture'); return { f, token: s.offerId }; }
async function prepared(f = updateFixture()) { const a = await available(f); const s = await f.controller.action({ kind: 'download-install', token: a.token, approved: true }, current); assert.equal(s.state, 'restart-awaiting-approval'); if (s.state !== 'restart-awaiting-approval') throw Error('fixture'); return { f, token: s.restartId }; }
for (const missing of ['source', 'transport', 'clock', 'ledger', 'adapter'] as const) test('missing ' + missing + ' disables before I/O', async () => {
  const f = updateFixture(), c = new AppUpdateController({ ...f.deps, [missing]: null });
  assert.ok(['unconfigured','disabled'].includes((await c.check(current)).state)); assert.deepEqual(f.requests, []); assert.equal(f.effects.length, 0);
});
test('valid passive discovery fetches only JSON and signed envelope; consent downloads exact artifact and restart needs new token', async () => {
  const { f, token } = await available(); assert.equal(f.requests.length, 2); assert.equal(f.effects.length, 0);
  const s = await f.controller.action({ kind: 'download-install', token, approved: true }, current);
  assert.equal(s.state, 'restart-awaiting-approval'); assert.equal(f.requests.length, 3); assert.ok(f.effects.includes('fake-prepare-install')); assert.ok(!f.effects.includes('fake-restart'));
  if (s.state !== 'restart-awaiting-approval') return;
  assert.notEqual(s.restartId, token);
  await f.controller.action({ kind: 'restart', token: s.restartId, approved: true }, current);
  assert.deepEqual(f.effects.slice(-4), ['lock','flush','fake-restart','unlock']);
});
for (const patch of [{ approved: false }, { token: 'unknown' }, { url: 'https://evil.test/' }, { kind: 'restart' }]) test('reject invalid or premature consent ' + JSON.stringify(patch), async () => {
  const { f, token } = await available(); const result = await f.controller.action({ kind: 'download-install', token, approved: true, ...patch } as any, current);
  assert.equal(result.state, 'blocked'); assert.equal(f.requests.length, 2); assert.equal(f.effects.length, 0);
});
for (const [field, value] of [ ['issuer','other.publisher'],['keyId','OTHER'],['packageId','wrong'],['arch','arm64'],['platform','linux'],['channel','beta'],['version','01.0.1'],['version','1.0.1-beta'],['artifactUrl','https://evil.test/file.nupkg'],['artifactUrl','https://github.com/TEST-ONLY/offline-fixture/releases/download/v1.0.1/../bad'],['artifactBytes',0],['artifactBytes',5000],['sha256','xyz'],['expiresAt',1_800_000_000_000],['issuedAt',1_800_000_000_001] ] as const) test('signed metadata rejects ' + field + '=' + value, async () => {
  const f = updateFixture(); f.metadata[field] = value; assert.equal((await f.controller.check(current)).state, 'blocked'); assert.ok(f.requests.length <= 2); assert.equal(f.effects.length, 0);
});
for (const version of ['1.0.0','0.9.0']) test('current/older signed version never shows icon ' + version, async () => {
  const f = updateFixture(); f.metadata.version = version; assert.equal((await f.controller.check(current)).state, 'current'); assert.equal(f.requests.length, 2);
});
test('signature corruption rejects before artifact', async () => {
  const f = updateFixture(), e = JSON.parse(f.encode(f.metadata).toString()); const sig = Buffer.from(e.signature, 'base64'); sig[0] ^= 1; e.signature = sig.toString('base64'); f.envelope = Buffer.from(JSON.stringify(e));
  assert.equal((await f.controller.check(current)).state, 'blocked'); assert.equal(f.requests.length, 2);
});
test('metadata altered after signing rejects', async () => {
  const f = updateFixture(), e = JSON.parse(f.encode(f.metadata).toString()); e.metadata = Buffer.from(JSON.stringify({ ...f.metadata, sha256: 'd'.repeat(64) })).toString('base64'); f.envelope = Buffer.from(JSON.stringify(e));
  assert.equal((await f.controller.check(current)).state, 'blocked');
});
test('wrong public anchor cannot trust GitHub ownership', async () => {
  const f = updateFixture(); (f.source.publisher as any).publicKeyPem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
  f.setRecord({ ...f.ledger.read(), binding: installedUpdateBinding(f.source, f.adapter.identity) });
  const c = new AppUpdateController({ ...f.deps, source: f.source }); assert.equal((await c.check(current)).state, 'blocked'); assert.equal(f.requests.length, 2);
});
for (const kind of ['draft','prerelease','cross-repo','asset-name','asset-type','asset-path','missing-signature','oversize-json']) test('untrusted GitHub hints reject ' + kind, async () => {
  const f = updateFixture(), r = f.release();
  if (kind === 'draft' || kind === 'prerelease') r[kind] = true;
  if (kind === 'cross-repo') r.html_url = 'https://github.com/hostile/repo/releases/tag/v1.0.1';
  if (kind === 'asset-name') r.assets[0].name = '../../fake';
  if (kind === 'asset-type') r.assets[0].content_type = 'text/html';
  if (kind === 'asset-path') r.assets[0].browser_download_url = 'http://127.0.0.1/private';
  if (kind === 'missing-signature') f.envelope = Buffer.from('{}');
  if (kind === 'oversize-json') r.body = 'x'.repeat(512*1024);
  f.releaseHint = r; assert.equal((await f.controller.check(current)).state, 'blocked'); assert.equal(f.effects.length, 0);
});
for (const fault of ['short','oversized','digest','interrupted','publisher','package']) test('artifact quarantine rejects ' + fault + ' before prepare', async () => {
  const { f, token } = await available();
  if (fault === 'short') f.payload = f.payload.subarray(1);
  if (fault === 'oversized') f.payload = Buffer.concat([f.payload, Buffer.from('x')]);
  if (fault === 'digest') f.payload = Buffer.alloc(f.payload.length, 1);
  if (fault === 'interrupted') f.modifyHop = (h, u) => u.endsWith('.nupkg') ? { ...h, body: (async function*(){ yield Buffer.from('x'); throw Error('connection interrupted'); })() } : h;
  if (fault === 'publisher') f.qualifyPatch = { certificateSha256: 'f'.repeat(64) };
  if (fault === 'package') f.qualifyPatch = { packageId: 'evil' as any };
  assert.equal((await f.controller.action({ kind: 'download-install', token, approved: true }, current)).state, 'blocked');
  assert.ok(!f.effects.includes('fake-prepare-install')); assert.ok(f.effects.includes('discard'));
  if (fault === 'digest') assert.ok(!f.effects.includes('qualify'), 'hash failure must reject before the independent archive qualifier');
});
test('uncommitted discovery can reoffer after reload without authorizing effects', async () => { const { f } = await available(); const c = new AppUpdateController(f.deps); assert.equal((await c.check(current)).state, 'verified-available'); assert.equal(f.ledger.read().revision,0); assert.equal(f.effects.length,0); });
test('clock rollback and expiry remove details before click', async () => {
  for (const clock of [1_799_999_999_000,1_800_000_060_000]) { const { f } = await available(); f.now = clock; const s = f.controller.snapshot(); assert.equal(s.state, 'blocked'); assert.ok(!('version' in s)); }
});
test('ledger mutation removes offer', async () => { const { f } = await available(); f.setRecord({ ...f.ledger.read(), revision: 99 }); assert.equal(f.controller.snapshot().state, 'blocked'); });
test('clock rollback below a prior observation fails even above the durable floor', async () => { const { f } = await available(); f.now += 1000; assert.equal(f.controller.snapshot().state, 'verified-available'); f.now -= 1; assert.equal(f.controller.snapshot().state, 'blocked'); });
test('capability revocation removes offer and details', async () => { const { f } = await available(); f.live = false; assert.equal(f.controller.snapshot().state, 'blocked'); });
test('stale navigation during signed metadata cannot publish', async () => {
  const f = updateFixture(); let release!: () => void; const wait = new Promise<void>(r => release = r);
  f.beforeHop = async u => { if (u.endsWith('.json')) await wait; };
  const check = f.controller.check(current); await new Promise(r => setImmediate(r)); f.controller.invalidate(); release(); await check;
  assert.equal(f.controller.snapshot().state, 'blocked'); assert.equal(f.ledger.read().revision, 0);
});
test('invalidated check fences old valid result after new invalid response', async () => {
  const f = updateFixture(); let release!: () => void; const wait = new Promise<void>(r => release = r); let first = true;
  f.beforeHop = async () => { if (first) { first = false; await wait; } };
  const old = f.controller.check(current); await new Promise(r => setImmediate(r)); f.controller.invalidate('new-context'); f.envelope = Buffer.from('{}');
  assert.equal((await f.controller.check(current)).state, 'blocked'); release(); await old; assert.equal(f.controller.snapshot().state, 'blocked'); assert.equal(f.ledger.read().revision, 0);
});
test('navigation during download prevents package/install effects', async () => {
  const { f, token } = await available(); f.beforeHop = async u => { if (u.endsWith('.nupkg')) f.controller.invalidate(); };
  assert.equal((await f.controller.action({ kind: 'download-install', token, approved: true }, current)).state, 'blocked'); assert.ok(!f.effects.includes('qualify'));
});
for (const mode of ['busy','flush-failed','epoch-changed','old-token']) test('restart interlock rejects ' + mode, async () => {
  const { f, token } = await prepared(); if (mode === 'busy') f.idle = false; if (mode === 'flush-failed') f.saved = false; if (mode === 'epoch-changed') f.activityChanged = true;
  assert.equal((await f.controller.action({ kind: 'restart', token: mode === 'old-token' ? 'wrong' : token, approved: true }, current)).state, 'blocked'); assert.ok(!f.effects.includes('fake-restart'));
});
for (const redirect of ['https://evil.test/a','http://release-assets.githubusercontent.com/github-production-release-asset/123/a','https://release-assets.githubusercontent.com.evil.test/a','https://release-assets.githubusercontent.com/github-production-release-asset/999/a','https://user@release-assets.githubusercontent.com/github-production-release-asset/123/a','https://release-assets.githubusercontent.com/github-production-release-asset/123/%2e%2e/a']) test('hostile redirect blocked ' + redirect, async () => {
  const f = updateFixture(); f.modifyHop = h => ({ ...h, status: 302, location: redirect });
  const c = { signal: new AbortController().signal, current, now: () => f.now, installedVersion: '1.0.0', lastAcceptedVersion: '1.0.0' };
  await assert.rejects(async () => { for await (const _ of readGitHubBytes(f.source, f.transport, f.metadata.artifactUrl, 4096, true, c)) {} }); assert.equal(f.requests.length, 1);
});
test('one approved CDN hop streams bytes, a second redirect is refused', async () => {
  for (const twice of [false,true]) {
    const f = updateFixture(), cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/123/abcdef?sig=TEST_ONLY';
    f.modifyHop = (h,u) => !u.includes('release-assets.') || twice ? { ...h, status: 302, location: cdn } : h;
    const c = { signal: new AbortController().signal, current, now: () => f.now, installedVersion: '1.0.0', lastAcceptedVersion: '1.0.0' };
    const run = async () => { const b = []; for await (const v of readGitHubBytes(f.source, f.transport, f.metadata.artifactUrl, 4096, true, c)) b.push(v); return Buffer.concat(b); };
    if (twice) await assert.rejects(run); else assert.deepEqual(await run(), f.payload); assert.equal(f.requests.length, 2);
  }
});
test('actual guarded IPC rejects foreign frame, navigation and stale action, and production does no I/O', async () => {
  const handlers = new Map<string, Function>(), sender = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
  const e: any = { sender, senderFrame: sender.mainFrame }, valid = (ev: any) => ev.sender === sender && ev.senderFrame === sender.mainFrame;
  registerAppUpdateIpc(secureIpc({ handle: (n: string, fn: Function) => handlers.set(n,fn) } as any, valid), valid);
  const session = await handlers.get('app-update:open')!(e);
  assert.deepEqual(session.state,{state:'disabled',reason:'installed-security-capability-unconfigured'});
  await assert.rejects(handlers.get('app-update:status')!({ ...e, senderFrame: {} }, session.lease), /IPC_SENDER/);
  sender.emit('did-start-navigation'); await assert.rejects(handlers.get('app-update:status')!(e, session.lease), /UPDATE_SESSION/);
  assert.equal(sender.listenerCount('did-start-navigation'), 0);
});
