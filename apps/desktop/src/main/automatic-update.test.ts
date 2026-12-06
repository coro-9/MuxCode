import { publisherIdentitySha256, type GitHubUpdateSource } from './github-update-discovery.js';
// OFFLINE SYNTHETIC AUTOMATIC-UPDATE E2E. Real Ed25519 signatures, real disk
// adapter, real native composition and real file ledger; synthetic OS
// inspection/witness/clock/transport only. No installer, no Windows profile,
// no production key, no network. Run via scripts/windows/desktop-tests.ps1.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createAutomaticUpdateDriver } from './update-auto.js';
import { createPublisherInstalledUpdateControllerAsync } from './installed-update-runtime.js';
import { deriveInstalledUpdateProvisioning } from './update-provisioning.js';
import { createRegistryUpdateWitness } from './windows-registry-witness.js';
import { createWindowsUpdateNative, type ManualSquirrelLaunch, type WindowsFileInspection, type WindowsUpdateOs, type WindowsUpdateNativeOptions } from './windows-update-native.js';
import { WindowsManualUpdateAdapter } from './windows-manual-update-adapter.js';
import { createInstalledUpdateController } from './installed-update-runtime.js';
import { openUpdateSecurityLedger, type UpdateLedgerWitness } from './update-security-ledger.js';
import { installedUpdateBinding } from './installed-update-binding.js';
import { authenticateWindowsUpdateMetadata } from './windows-update-workflow.js';
import { updateFixture } from './app-updates.fixture.js';
import type { ManualUpdateAdapter, UpdateQualification } from './app-updates.js';

const roots: string[] = [];
const owner = 'S-1-5-21-100-200-300-400';
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
afterEach(() => { for (const root of roots.splice(0)) { assert.ok(path.basename(root).startsWith('TEST-ONLY-')); fs.rmSync(root, { recursive: true, force: true }); } });

function acl(): WindowsFileInspection {
  return { currentSid: owner, ownerSid: owner, protected: true, rules: [
    { sid: owner, allow: true, rights: 2032127 }, { sid: 'S-1-5-32-544', allow: true, rights: 2032127 },
    { sid: 'S-1-5-18', allow: true, rights: 2032127 }, { sid: 'S-1-1-0', allow: true, rights: 1179817 }] };
}
const pe = () => { const b = Buffer.alloc(256); b.writeUInt16LE(0x5a4d); b.writeUInt32LE(64, 60); b.writeUInt32LE(0x4550, 64); b.writeUInt16LE(0x8664, 68); b.writeUInt16LE(0x20b, 88); return b; };
function zip(rows: { path: string; data: Buffer }[]): Buffer {
  const local: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  for (const r of rows) {
    const name = Buffer.from(r.path); let crc = 0xffffffff;
    for (const b of r.data) { crc ^= b; for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } crc = (crc ^ 0xffffffff) >>> 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(r.data.length, 18); h.writeUInt32LE(r.data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(r.data.length, 20); c.writeUInt32LE(r.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    local.push(h, name, r.data); central.push(c, name); offset += h.length + name.length + r.data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(rows.length, 8); end.writeUInt16LE(rows.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dir, end]);
}

/** Real installed layout + real adapter/native/ledger over synthetic OS and
 * transport. mode selects the binary trust model: authenticode or the
 * Ed25519-manifest hash pinning used by the unsigned FREE build. */
function fixture(mode: 'authenticode' | 'ed25519-manifest' = 'ed25519-manifest') {
  const raw = updateFixture();
  const f = raw as Omit<typeof raw, 'source'> & { source: GitHubUpdateSource };
  if(mode === 'ed25519-manifest') {
    const { publisherCertificateSha256, ...rest } = raw.source;
    f.source={...rest,publisherSignature:'ed25519-manifest',publisherKeySpkiSha256:sha(createPublicKey(raw.source.publisher.publicKeyPem).export({format:'der',type:'spki'}))};
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'TEST-ONLY-auto-update-')); roots.push(root);
  const staging = path.join(root, 'update-staging'), security = path.join(staging, 'security'), app = path.join(root, 'app-1.0.0');
  fs.mkdirSync(security, { recursive: true }); fs.mkdirSync(app);
  const mainExe = path.join(app, 'muxcode.exe'), mainBytes = pe();
  fs.writeFileSync(mainExe, mainBytes);
  fs.writeFileSync(path.join(root, 'Update.exe'), 'SYNTHETIC updater never executed');
  fs.writeFileSync(path.join(root, 'muxcode.exe'), 'stub');
  const state = { live: true, closing: true, launches: [] as ManualSquirrelLaunch[], badAcl: false, parentBad: false, quit: [] as (() => void)[], held: false };
  const cert = publisherIdentitySha256(f.source), updaterCert = 'b'.repeat(64);
  const sig = (file: string): WindowsFileInspection['signature'] => mode === 'ed25519-manifest'
    ? { status: 'NotSigned', type: 'None', certificateSha256: '', productName: 'MuxCode', originalFilename: 'muxcode.exe', productVersion: file === mainExe ? '1.0.0' : '1.0.1' }
    : { status: 'Valid', type: 'Authenticode', certificateSha256: file === path.join(root, 'Update.exe') ? updaterCert : cert, productName: 'MuxCode', originalFilename: 'muxcode.exe', productVersion: file === mainExe ? '1.0.0' : '1.0.1' };
  const osSeam: WindowsUpdateOs = {
    inspect(file, signature, parent) {
      const base = acl(), value: WindowsFileInspection = state.badAcl ? { ...base, protected: false } : base;
      return { ...value, ...(signature ? { signature: sig(file) } : {}),
        ...(parent ? { parent: { pid: process.pid, startTicks: '638980000000000000', executable: state.parentBad ? path.join(app, 'other.exe') : mainExe } } : {}) };
    },
    launch: request => { state.launches.push(request); },
  };
  const identity: ManualUpdateAdapter['identity'] = { installed: true, version: '1.0.0', installationId: 'TEST_ONLY_INSTALL', packageId: 'muse_code_desktop_windows', platform: 'win32', arch: 'x64', channel: 'stable', certificateSha256: publisherIdentitySha256(f.source) };
  const witnessStore = { v: undefined as { revision: number; sha256: string } | undefined };
  const witness: UpdateLedgerWitness = {
    read: () => witnessStore.v ?? { revision: -1, sha256: 'absent' },
    compareAndSwap(previous, next) { const c = witnessStore.v ?? { revision: -1, sha256: 'absent' }; if (c.revision !== previous.revision || c.sha256 !== previous.sha256) return false; witnessStore.v = { ...next }; return true; },
  };
  const record0 = { revision: 0, binding: installedUpdateBinding(f.source, identity), version: '1.0.0', metadataSha256: '0'.repeat(64), clock: f.now - 1 };
  const recordBytes = Buffer.from(JSON.stringify(record0));
  fs.writeFileSync(path.join(security, 'update-security.json'), recordBytes);
  witnessStore.v = { revision: 0, sha256: sha(recordBytes) };
  const ledger = openUpdateSecurityLedger(security, witness);
  const barrier = {
    actionable: () => state.live,
    async acquire() { state.held = true; return { snapshot: () => ({ known: true, activityEpoch: 1, dataRevision: 1, running: false, approvalPending: false, pendingSend: false, stopping: false, persistencePending: false }), async flush() { return true; }, release() { state.held = false; } }; },
    requestQuit: (commit: () => void) => { state.quit.push(commit); },
  };
  const options: WindowsUpdateNativeOptions = { identity, installRoot: root, directory: staging, ownerSid: owner,
    updaterSha256: sha(fs.readFileSync(path.join(root, 'Update.exe'))), updaterCertificateSha256: mode === 'ed25519-manifest' ? '0'.repeat(64) : updaterCert,
    powershellExecutable: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', maxArtifactBytes: f.source.publisher.maxArtifactBytes,
    publisherSignature: mode, mainSha256: mode === 'ed25519-manifest' ? sha(mainBytes) : undefined, barrier };
  const adapter = new WindowsManualUpdateAdapter({ identity, directory: staging, maxArtifactBytes: options.maxArtifactBytes, native: createWindowsUpdateNative(options, osSeam) });
  const controller = () => createInstalledUpdateController(f.source, { authorize: () => true, identity, directory: staging, maxArtifactBytes: options.maxArtifactBytes, clock: () => f.now, ledger, transport: f.transport, adapter });
  const driver = () => createAutomaticUpdateDriver({ controller, running: () => state.live });
  const publish = (version: string, exe = pe()) => {
    const rows = [
      { path: 'muse_code_desktop_windows.nuspec', data: Buffer.from(`<package><metadata><id>muse_code_desktop_windows</id><version>${version}</version></metadata></package>`) },
      { path: 'lib/net45/muxcode.exe', data: exe },
      { path: 'lib/net45/muxcode_ExecutionStub.exe', data: Buffer.from('SIGNED-METADATA-BOUND stub') },
      { path: 'lib/net45/resources/app.asar', data: Buffer.from('SIGNED-METADATA-BOUND app') }];
    f.payload = zip(rows);
    const dir = `https://github.com/TEST-ONLY/offline-fixture/releases/download/v${version}/`;
    Object.assign(f.metadata, { version, artifactUrl: dir + `muse_code_desktop_windows-${version}-full.nupkg`, artifactBytes: f.payload.length, sha256: sha(f.payload), mainSha256: sha(exe) });
    f.envelope = undefined;
    f.releaseHint = { draft: false, prerelease: false, tag_name: 'v' + version, html_url: `https://github.com/TEST-ONLY/offline-fixture/releases/tag/v${version}`, assets: [
      { name: 'muxcode-update.json', state: 'uploaded', content_type: 'application/json', size: f.encode(f.metadata).length, browser_download_url: dir + 'muxcode-update.json' },
      { name: `muse_code_desktop_windows-${version}-full.nupkg`, state: 'uploaded', content_type: 'application/octet-stream', size: f.payload.length, browser_download_url: f.metadata.artifactUrl }] };
  };
  publish('1.0.1');
  return { f, root, staging, security, app, mainExe, mainBytes, state, identity, ledger, adapter, controller, driver, publish, options };
}

/** Wait until the driver's controller reaches a terminal state — the single
 * launch pass has no timers, so quiescence means the pass finished. */
async function settle(d: { state: () => { state: string } }, ms = 10000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const s = d.state();
    if (['restart-awaiting-approval', 'current', 'blocked', 'disabled'].includes(s.state)) return s;
    await new Promise(r => setTimeout(r, 5));
  }
  return d.state();
}
/** Fresh-launch driver over the same installed state (new adapter+native,
 * shared durable dirs/ledger — the real resume scenario). */
function relaunch(x: ReturnType<typeof fixture>, osSeam?: WindowsUpdateOs) {
  const adapter = new WindowsManualUpdateAdapter({ identity: x.identity, directory: x.staging, maxArtifactBytes: x.options.maxArtifactBytes,
    native: createWindowsUpdateNative(x.options, osSeam ?? nullOs(x)) });
  return createAutomaticUpdateDriver({ controller: () => createInstalledUpdateController(x.f.source, {
    // Explicit offline fixture authorization, never production qualification.
    authorize: () => true, identity: x.identity, directory: x.staging, maxArtifactBytes: x.options.maxArtifactBytes,
    clock: () => x.f.now, ledger: x.ledger, transport: x.f.transport, adapter }), running: () => x.state.live });
}
function nullOs(x: ReturnType<typeof fixture>): WindowsUpdateOs {
  return { inspect: (file, signature, parent) => {
    const base = acl();
    return { ...base, ...(signature ? { signature: { status: 'NotSigned', type: 'None', certificateSha256: '', productName: 'MuxCode', originalFilename: 'muxcode.exe', productVersion: file === x.mainExe ? '1.0.0' : '1.0.1' } } : {}),
      ...(parent ? { parent: { pid: process.pid, startTicks: '638980000000000000', executable: x.mainExe } } : {}) }; },
    launch: r => { x.state.launches.push(r); } };
}

test('automatic driver performs exactly one launch check, downloads, qualifies and stages', async () => {
  const x = fixture(), d = x.driver();
  d.begin(); d.begin(); // second begin is a no-op
  assert.equal((await settle(d)).state, 'restart-awaiting-approval');
  assert.equal(x.f.requests.length, 3); // api releases/latest + muxcode-update.json + nupkg — once only
  await new Promise(r => setTimeout(r, 50));
  assert.equal(x.f.requests.length, 3); // no polling after settling
  const prepared = fs.readdirSync(x.staging).filter(n => n.startsWith('accepted-'));
  assert.equal(prepared.length, 1);
  assert.equal(x.ledger.read().version, '1.0.1');
});

test('no eligible update keeps state current with zero staging', async () => {
  const x = fixture(); x.publish('1.0.0'); // complete signed release for the installed version — nothing newer
  const d = x.driver(); d.begin();
  assert.equal((await settle(d)).state, 'current');
  assert.deepEqual(fs.readdirSync(x.staging).filter(n => n.startsWith('accepted-')), []);
});

test('a refused Windows bootstrap can recover, authenticate and stage in the same process', async () => {
  const x = fixture();
  let attempt = 0;
  let retry: (() => void) | undefined;
  const driver = createAutomaticUpdateDriver({
    controller: () => ++attempt === 1
      ? createPublisherInstalledUpdateControllerAsync(null, undefined, {}, undefined, 'authority-bootstrap')
      : x.controller(),
    running: () => true,
    scheduleRetry: (run, ms) => { assert.equal(ms, 5000); retry = run; return () => { retry = undefined; }; },
  });
  driver.begin();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(driver.presentation().state, 'disabled');
  assert.equal(x.f.requests.length, 0);
  assert.ok(retry); retry();
  assert.equal((await settle(driver)).state, 'restart-awaiting-approval');
  assert.equal(attempt, 2); assert.equal(x.f.requests.length, 3);
  driver.dispose();
});

test('a failed helper integrity check never schedules a retry, and quit cancels a transient retry', async () => {
  for (const phase of ['authority-protection', 'authority-bootstrap'] as const) {
    let queued = false, cancelled = false;
    const driver = createAutomaticUpdateDriver({
      controller: () => createPublisherInstalledUpdateControllerAsync(null, undefined, {}, undefined, phase),
      running: () => true, scheduleRetry: () => { queued = true; return () => { cancelled = true; }; },
    });
    driver.begin();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(queued, phase === 'authority-bootstrap');
    driver.dispose();
    assert.equal(cancelled, queued);
  }
});

test('network failure blocks the update pass without affecting startup or shutdown', async () => {
  const x = fixture();
  x.f.transport = async () => { throw Error('SYNTHETIC_NETWORK_DOWN'); };
  const d = x.driver(); d.begin();
  assert.equal((await settle(d)).state, 'blocked');
  assert.equal(d.exitApplyCommit(), null);
});

test('exit apply commits exactly once at the shutdown boundary without relaunch', async () => {
  const x = fixture(), d = x.driver();
  d.begin();
  assert.equal((await settle(d)).state, 'restart-awaiting-approval');
  const commit = d.exitApplyCommit();
  assert.ok(commit);
  assert.equal(x.state.launches.length, 0); // memory-only until the commit point
  commit();
  assert.equal(x.state.launches.length, 1);
  const r = x.state.launches[0];
  assert.equal(r.relaunch, false);
  assert.equal(r.updater, path.join(x.root, 'Update.exe'));
  assert.equal(r.parent.executable, x.mainExe);
  assert.equal(d.exitApplyCommit(), null); // single-shot
});

test('prepared update resumes on a fresh launch with no network and applies at exit', async () => {
  const x = fixture(), d = x.driver();
  d.begin();
  assert.equal((await settle(d)).state, 'restart-awaiting-approval');
  // Fresh launch: unreachable network; durable resume must restore the apply.
  let networkCalls=0; x.f.transport = async () => { networkCalls++; throw Error('SYNTHETIC_NETWORK_DOWN'); };
  const d2 = relaunch(x);
  d2.begin();
  assert.equal((await settle(d2)).state, 'restart-awaiting-approval');
  const commit = d2.exitApplyCommit();
  assert.ok(commit); commit();
  assert.equal(x.state.launches.length, 1);
  assert.equal(x.state.launches[0].relaunch, false);
  assert.equal(networkCalls,0);
});

test('tampered prepared package is preserved as evidence, never applied', async () => {
  const x = fixture(), d = x.driver(); d.begin();
  assert.equal((await settle(d)).state, 'restart-awaiting-approval');
  const dir = path.join(x.staging, fs.readdirSync(x.staging).find(n => n.startsWith('accepted-'))!);
  const file = path.join(dir, 'muse_code_desktop_windows-1.0.1-full.nupkg');
  fs.appendFileSync(file, 'tamper');
  x.f.transport = async () => { throw Error('SYNTHETIC_NETWORK_DOWN'); };
  const d2 = relaunch(x);
  d2.begin(); await settle(d2);
  assert.equal(d2.state().state !== 'restart-awaiting-approval', true);
  assert.equal(d2.exitApplyCommit(), null);
  assert.equal(x.state.launches.length, 0);
  assert.ok(fs.existsSync(file)); // evidence retained
});

test('ledger floor and receipt binding reject a downgrade or replay resume', async () => {
  const x = fixture(), d = x.driver(); d.begin();
  assert.equal((await settle(d)).state, 'restart-awaiting-approval');
  assert.equal(x.ledger.read().version, '1.0.1');
  // A prepared record older than the accepted floor cannot resume.
  const dir = path.join(x.staging, fs.readdirSync(x.staging).find(n => n.startsWith('accepted-'))!);
  const receipt = JSON.parse(fs.readFileSync(path.join(dir, 'prepared.json'), 'utf8'));
  receipt.qualification.version = '1.0.0';
  fs.writeFileSync(path.join(dir, 'prepared.json'), JSON.stringify(receipt));
  x.f.transport = async () => { throw Error('SYNTHETIC_NETWORK_DOWN'); };
  const d2 = relaunch(x);
  d2.begin(); await settle(d2);
  assert.equal(d2.state().state !== 'restart-awaiting-approval', true);
  assert.equal(x.state.launches.length, 0);
});

test('unsigned manifest mode rejects a package whose extracted exe hash differs', async () => {
  const x = fixture();
  // Sign metadata for exe A but ship a package containing exe B.
  x.publish('1.0.1', Buffer.from('DIFFERENT EXE BYTES'));
  const rows = [
    { path: 'muse_code_desktop_windows.nuspec', data: Buffer.from('<package><metadata><id>muse_code_desktop_windows</id><version>1.0.1</version></metadata></package>') },
    { path: 'lib/net45/muxcode.exe', data: pe() },
    { path: 'lib/net45/muxcode_ExecutionStub.exe', data: Buffer.from('SIGNED-METADATA-BOUND stub') },
    { path: 'lib/net45/resources/app.asar', data: Buffer.from('SIGNED-METADATA-BOUND app') }];
  x.f.payload = zip(rows); x.f.metadata.artifactBytes = x.f.payload.length; x.f.metadata.sha256 = sha(x.f.payload); x.f.envelope = undefined;
  const d = x.driver(); d.begin();
  assert.equal((await settle(d)).state, 'blocked');
  assert.equal(x.state.launches.length, 0);
});

test('wrong signing key fails closed before any artifact download', async () => {
  const x = fixture();
  const wrong = generateKeyPairSync('ed25519');
  const raw = Buffer.from(JSON.stringify(x.f.metadata));
  x.f.envelope = Buffer.from(JSON.stringify({ metadata: raw.toString('base64'), signature: sign(null, raw, wrong.privateKey).toString('base64') }));
  const d = x.driver(); d.begin();
  assert.equal((await settle(d)).state, 'blocked');
  assert.deepEqual(x.f.requests.length, 2); // api + metadata only; artifact never fetched
});

test('interrupted shutdown before the commit point never dispatches', async () => {
  const x = fixture(), d = x.driver(); d.begin();
  assert.equal((await settle(d)).state, 'restart-awaiting-approval');
  // Quit aborted before Phase B: exitApplyCommit is never reached.
  assert.equal(x.state.launches.length, 0);
});

test('shared adapter prevents a second dispatch across driver and IPC leases', async () => {
  const x = fixture();
  const d = createAutomaticUpdateDriver({ controller: () => createInstalledUpdateController(x.f.source, {
    // Explicit offline fixture authorization, never production qualification.
    authorize: () => true, identity: x.identity, directory: x.staging, maxArtifactBytes: x.options.maxArtifactBytes,
    clock: () => x.f.now, ledger: x.ledger, transport: x.f.transport, adapter: x.adapter }), running: () => x.state.live });
  d.begin();
  assert.equal((await settle(d)).state, 'restart-awaiting-approval');
  const commit = d.exitApplyCommit(); assert.ok(commit);
  commit();
  const q: UpdateQualification = { sha256: x.f.metadata.sha256, version: '1.0.1', certificateSha256: publisherIdentitySha256(x.f.source),
    packageId: 'muse_code_desktop_windows', platform: 'win32', arch: 'x64', channel: 'stable' };
  assert.throws(() => x.adapter.prepareExitApply(q, () => true));
  assert.equal(x.state.launches.length, 1);
});

test('corrupt protected ledger fails closed and never resets', async () => {
  const x = fixture();
  fs.writeFileSync(path.join(x.security, 'update-security.json'), JSON.stringify({ revision: 0, binding: 'a'.repeat(64), version: '9.9.9', metadataSha256: '0'.repeat(64), clock: 1 }));
  const d = x.driver(); d.begin();
  assert.equal((await settle(d)).state !== 'restart-awaiting-approval', true);
  assert.equal(x.state.launches.length, 0);
});

test('authenticode mode keeps certificate pinning and relaunch on manual restart', async () => {
  const x = fixture('authenticode'), d = x.driver(); d.begin();
  assert.equal((await settle(d)).state, 'restart-awaiting-approval');
  const commit = d.exitApplyCommit(); assert.ok(commit);
  commit();
  assert.equal(x.state.launches[0].relaunch, false);
  assert.equal(x.state.launches[0].updaterCertificateSha256, 'b'.repeat(64));
});

test('registry witness CAS adapter preserves exact monotonic transitions', () => {
  let stored = { revision: -1, sha256: 'absent' };
  const witness = createRegistryUpdateWitness('X:\\unused\\reg.exe', 'HKCU\\T', 'w', args => {
    const request = JSON.parse(args[0]);
    if (request.action === 'read') return JSON.stringify(stored);
    if (stored.revision !== request.previous.revision || stored.sha256 !== request.previous.sha256) return 'false';
    stored = request.next; return 'true';
  });
  assert.deepEqual(witness.read(), { revision: -1, sha256: 'absent' });
  assert.equal(witness.compareAndSwap({ revision: -1, sha256: 'absent' }, { revision: 0, sha256: 'a'.repeat(64) }), true);
  assert.equal(witness.compareAndSwap({ revision: -1, sha256: 'absent' }, { revision: 0, sha256: 'b'.repeat(64) }), false);
  assert.equal(witness.compareAndSwap({ revision: 0, sha256: 'a'.repeat(64) }, { revision: 1, sha256: 'b'.repeat(64) }), true);
});

test('production provisioning requires configured source and qualified installer trust', () => {
  const x = fixture();
  const store = new Map<string, string>();
  const io = {
    inspect: () => ({ ...acl() }),
    provisionProtected: () => undefined,
    witness: () => createRegistryUpdateWitness('X:\\unused\\reg.exe', 'HKCU\\T', 'w', args => {
      if (args[0] === 'query') { const v = store.get('w'); if (!v) throw Error('nf'); return `    w    REG_SZ    ${v}`; }
      store.set('w', args[args.indexOf('/d') + 1]); return '';
    }),
    hashFile: (f: string) => ({ sha256: sha(fs.readFileSync(f)), bytes: fs.statSync(f).size }),
    now: () => x.f.now,
  };
  const env = { platform: 'win32', execPath: x.mainExe, isPackaged: true, version: '1.0.0', powershellExecutable: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', systemRoot: 'C:\\Windows' };
  // Ordinary callbacks cannot stand in for the protected installer authority.
  const legacyTrust = { installationId: x.identity.installationId, updaterSha256: 'b'.repeat(64),
    updaterCertificateSha256: 'c'.repeat(64), clock: io.now, witness: io.witness(), allowInitialize: true };
  assert.equal(deriveInstalledUpdateProvisioning(env, io, legacyTrust), null);
  for (const bad of [{ platform: 'linux' }, { isPackaged: false }, { version: '0.1.0-beta.13.19-review' }, { version: 'v1.0.0' }])
    assert.equal(deriveInstalledUpdateProvisioning({ ...env, ...bad }, io, legacyTrust), null);
});

test('release-sign tool round-trips a TEST-only envelope and verify self-checks', async () => {
  const { execFileSync } = await import('node:child_process');
  const tool = path.join(process.cwd(), 'scripts/windows/release-sign.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'TEST-ONLY-release-sign-')); roots.push(dir);
  // Test-only key material is explicitly created by the fixture. The release
  // CLI's path-based generate operation is disabled pending native custody.
  const keys = generateKeyPairSync('ed25519');
  const publicKey='TEST-ONLY-public.pem',pubFile=path.join(dir,publicKey);
  fs.writeFileSync(pubFile,keys.publicKey.export({type:'spki',format:'pem'}),{flag:'wx'});
  fs.writeFileSync(path.join(dir,'TEST-ONLY-private.pem'),keys.privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
  const nupkg = path.join(dir, 'muse_code_desktop_windows-1.0.1-full.nupkg');
  fs.writeFileSync(nupkg, zip([
    { path: 'muse_code_desktop_windows.nuspec', data: Buffer.from('<package><metadata><id>muse_code_desktop_windows</id><version>1.0.1</version></metadata></package>') },
    { path: 'lib/net45/muxcode.exe', data: pe() }]));
  const env = path.join(dir, 'muxcode-update.json');
  execFileSync(process.execPath, [tool, 'sign', '--key', path.join(dir, publicKey.replace('public', 'private')), '--nupkg', nupkg, '--version', '1.0.1', '--owner', 'test-owner', '--repo', 'test-repo', '--issuer', 'test.issuer', '--key-id', 'TEST', '--out', env], { stdio: 'pipe' });
  const verified = JSON.parse(execFileSync(process.execPath, [tool, 'verify', '--key', pubFile, '--envelope', env], { encoding: 'utf8' }));
  assert.equal(verified.signatureValid, true);
  assert.equal(verified.version, '1.0.1');
  const envelope = JSON.parse(fs.readFileSync(env, 'utf8'));
  const receipt = authenticateWindowsUpdateMetadata(Buffer.from(JSON.stringify(envelope)), {
    publicKeyPem: fs.readFileSync(pubFile, 'utf8'), issuer: 'test.issuer', keyId: 'TEST',
    metadataUrl: 'https://github.com/test-owner/test-repo/releases/download/v1.0.1/muxcode-update.json',
    artifactDirectoryUrl: 'https://github.com/test-owner/test-repo/releases/download/v1.0.1/', maxArtifactBytes: 1024 * 1024,
  }, { installedVersion: '1.0.0', lastAcceptedVersion: '1.0.0', now: () => Date.now() });
  assert.equal(receipt.ok, true);
});

test('no private key material exists in shipped update source files', () => {
  const dir = path.join(process.cwd(), 'apps/desktop/src/main');
  for (const name of ['update-auto.ts', 'update-provisioning.ts', 'windows-registry-witness.ts', 'publisher-release.generated.ts', 'publisher-update-config.ts'])
    assert.equal(/PRIVATE KEY/.test(fs.readFileSync(path.join(dir, name), 'utf8')), false, name);
});

test('branded Update.exe pin stays in sync with the packaging policy', async () => {
  const { SQUIRREL_UPDATER_PINS } = await import(pathToFileURL(path.join(process.cwd(), 'scripts/windows/squirrel-updater-policy.mjs')).href);
  const source = fs.readFileSync(path.join(process.cwd(), 'apps/desktop/src/main/update-provisioning.ts'), 'utf8');
  assert.ok(source.includes(SQUIRREL_UPDATER_PINS.branded));
});

test('a returned exit commit cannot be replayed', async () => {
  const x=fixture(),d=x.driver();d.begin();await settle(d);
  const commit=d.exitApplyCommit();assert.ok(commit);commit();
  assert.throws(commit,/consumed/);assert.equal(x.state.launches.length,1);
});

test('exit commit rechecks clock and disposed authority at the last boundary', async () => {
  for(const revoke of ['clock','dispose']){
    const x=fixture(),d=x.driver();d.begin();await settle(d);
    const commit=d.exitApplyCommit();assert.ok(commit);
    if(revoke==='clock')x.f.now-=60000;else d.dispose();
    assert.throws(commit);assert.equal(x.state.launches.length,0);
  }
});

test('replacing package and editable receipt cannot reuse the accepted metadata digest', async () => {
  const x=fixture(),d=x.driver();d.begin();await settle(d);
  const before=path.join(x.staging,fs.readdirSync(x.staging).find(n=>n.startsWith('accepted-'))!);
  const file=path.join(before,'muse_code_desktop_windows-1.0.1-full.nupkg');
  fs.appendFileSync(file,'FORGED-REPLACEMENT');
  const record=JSON.parse(fs.readFileSync(path.join(before,'prepared.json'),'utf8'));
  record.qualification.sha256=sha(fs.readFileSync(file));record.bytes=fs.statSync(file).size;
  fs.writeFileSync(path.join(before,'prepared.json'),JSON.stringify(record));
  const after=path.join(x.staging,'prepared-'+record.qualification.sha256);fs.renameSync(before,after);
  x.f.transport=async()=>{throw Error('SYNTHETIC_OFFLINE');};
  const next=relaunch(x);next.begin();await settle(next);
  assert.notEqual(next.state().state,'restart-awaiting-approval');assert.equal(next.exitApplyCommit(),null);
  assert.equal(x.state.launches.length,0);assert.ok(fs.existsSync(after));
});

test('retained helper receipts cannot hide a prepared update behind the scan limit', async () => {
  const x=fixture(),d=x.driver();d.begin();await settle(d);
  for(let n=0;n<70;n++)fs.writeFileSync(path.join(x.staging,'.dispatch-TEST-'+n+'.ready'),'retained diagnostic');
  x.f.transport=async()=>{throw Error('SYNTHETIC_OFFLINE');};
  const next=relaunch(x);next.begin();await settle(next);
  assert.equal(next.state().state,'restart-awaiting-approval');
});

test('registry errors and malformed state never become permission to initialize', () => {
  const failed=createRegistryUpdateWitness('X:\\unused\\reg.exe','HKCU\\T','w',()=>{throw Error('ACCESS_DENIED');});
  assert.throws(()=>failed.read(),/ACCESS_DENIED/);
  for(const invalid of ['null','{}','{"revision":-2,"sha256":"absent"}','{"revision":0,"sha256":"broken"}']){
    const witness=createRegistryUpdateWitness('X:\\unused\\reg.exe','HKCU\\T','w',()=>invalid);
    assert.throws(()=>witness.read());
  }
  const witness=createRegistryUpdateWitness('X:\\unused\\reg.exe','HKCU\\T','w',()=>{throw Error('should not invoke');});
  assert.throws(()=>witness.compareAndSwap({revision:4,sha256:'a'.repeat(64)},{revision:2,sha256:'b'.repeat(64)}),/invalid-transition/);
});

test('release provisioning rejects private and non-Ed25519 keys without writing config', async () => {
  const {execFileSync}=await import('node:child_process');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'TEST-ONLY-provision-key-'));roots.push(dir);
  const key=generateKeyPairSync('ed25519'),input=path.join(dir,'TEST-private.pem'),out=path.join(dir,'config.ts');
  fs.writeFileSync(input,key.privateKey.export({type:'pkcs8',format:'pem'}));
  const tool=path.join(process.cwd(),'scripts/windows/release-sign.mjs');
  const args=['provision','--public-key',input,'--owner','test-owner','--repo','test-repo','--repo-id','1','--config-out',out];
  assert.throws(()=>execFileSync(process.execPath,[tool,...args],{stdio:'pipe'}));assert.equal(fs.existsSync(out),false);
  const ec=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  fs.writeFileSync(input,ec.publicKey.export({type:'spki',format:'pem'}));
  assert.throws(()=>execFileSync(process.execPath,[tool,...args],{stdio:'pipe'}));assert.equal(fs.existsSync(out),false);
});

test('actual MAIN shutdown block applies only after successful final persistence', async () => {
  const source=fs.readFileSync(path.join(process.cwd(),'apps/desktop/src/main/index.ts'),'utf8');
  const begin=source.indexOf('          let automaticApplySafe = true;'),end=source.indexOf('        })()',begin);
  assert.ok(begin>0&&end>begin);
  const body=source.slice(begin,end),AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
  for(const failure of ['none','persistence','service','authority']){
    const events:string[]=[];const ok=async()=>{};
    const dependencies:any={
      updateBarrier:{commitShutdown(){events.push('commit-shutdown');}},
      hostService:{disposeAutoSleep(){},stop:ok},jevCredentials:{dispose(){}},personalScheduler:{stop(){}},studioReports:{dispose(){}},codingNotices:undefined,
      personalChannels:{dispose:ok},personalIpc:{dispose(){}},muxBotRunner:{shutdown:ok},personalRuntime:{dispose:ok},personalStore:{flushIfLagging:ok},
      muxBoost:{dispose:async()=>{events.push('settle-service');if(failure==='service')throw Error('failed');},killOnExit(){}},restrictedMuseLanes:new Map(),
      runtimes:{},providers:{dispose:ok},mainWindow:{isDestroyed:()=>false},
      persistence:{flush:async()=>{events.push('final-persistence');if(failure==='persistence')throw Error('failed');}},updatePersistencePending:0,
      updateProvisioning:Promise.resolve({asynchronous:{settleForShutdown:async()=>{
        events.push('settle-update-authority');
        if(failure==='authority')throw Error('failed');
      }}}),
      updateDriver:{exitApplyCommit:()=>()=>events.push('apply')},
    };
    await new AsyncFunction(...Object.keys(dependencies),body)(...Object.values(dependencies));
    assert.equal(events.includes('apply'),failure==='none');
    if(failure==='none'){
      assert.ok(events.indexOf('settle-update-authority')>events.indexOf('final-persistence'));
      assert.ok(events.indexOf('apply')>events.indexOf('settle-update-authority'));
    }
  }
});

test('F05 accepted preparation wins over reachable discovery with no duplicate download or ledger revision', async()=>{
  const x=fixture(),first=x.driver();first.begin();await settle(first);
  const revision=x.ledger.read().revision,requests=x.f.requests.length;
  x.publish('1.0.2');const next=relaunch(x);next.begin();next.begin();await settle(next);
  assert.equal(next.state().state,'restart-awaiting-approval');assert.equal(x.f.requests.length,requests);assert.equal(x.ledger.read().revision,revision);
  assert.equal(x.state.launches.length,0);next.dispose();assert.equal(next.exitApplyCommit(),null);
});
test('F05 direct ledger lookup survives 4100 unrelated prepared directories without traversal', async()=>{
  const x=fixture(),first=x.driver();first.begin();await settle(first);
  for(let n=0;n<4100;n++)fs.mkdirSync(path.join(x.staging,'prepared-'+n.toString(16).padStart(64,'0')));
  const requests=x.f.requests.length,next=relaunch(x);next.begin();await settle(next);
  assert.equal(next.state().state,'restart-awaiting-approval');assert.equal(x.f.requests.length,requests);assert.equal(x.state.launches.length,0);
});
test('F05 legacy recovery selects the exact ledger receipt beyond 64 decoys', async()=>{
  const x=fixture(),first=x.driver();first.begin();await settle(first);
  const from=path.join(x.staging,'accepted-'+x.ledger.read().metadataSha256);
  fs.renameSync(from,path.join(x.staging,'prepared-'+x.f.metadata.sha256));
  for(let n=0;n<80;n++)fs.mkdirSync(path.join(x.staging,'prepared-'+n.toString(16).padStart(64,'0')));
  const requests=x.f.requests.length,next=relaunch(x);next.begin();await settle(next);
  assert.equal(next.state().state,'restart-awaiting-approval');assert.equal(x.f.requests.length,requests);
});
test('F05 legacy scan overflow blocks instead of silently redownloading', async()=>{
  const x=fixture(),first=x.driver();first.begin();await settle(first);
  fs.renameSync(path.join(x.staging,'accepted-'+x.ledger.read().metadataSha256),path.join(x.staging,'prepared-'+x.f.metadata.sha256));
  for(let n=0;n<4097;n++)fs.mkdirSync(path.join(x.staging,'prepared-'+n.toString(16).padStart(64,'0')));
  const requests=x.f.requests.length,next=relaunch(x);next.begin();await settle(next);
  assert.equal(next.state().state,'blocked');assert.equal(x.f.requests.length,requests);assert.equal(next.exitApplyCommit(),null);
});
test('trust17 expired accepted preparation is retained but cannot resume or apply', async()=>{
  const x=fixture(),first=x.driver();first.begin();await settle(first);x.f.now+=86400000;
  const requests=x.f.requests.length,next=relaunch(x);next.begin();await settle(next);
  assert.equal(next.state().state,'blocked');assert.equal(x.f.requests.length,requests+2);assert.equal(next.exitApplyCommit(),null);
});
test('F05 partial preparation remains evidence and blocks network and unsafe apply', async()=>{
  const x=fixture(),first=x.driver();first.begin();await settle(first);
  const dir=path.join(x.staging,'accepted-'+x.ledger.read().metadataSha256),receipt=path.join(dir,'prepared.json');
  fs.renameSync(receipt,path.join(dir,'prepared.pending'));
  const requests=x.f.requests.length,next=relaunch(x);next.begin();await settle(next);
  assert.equal(next.state().state,'blocked');assert.equal(x.f.requests.length,requests);assert.equal(next.exitApplyCommit(),null);assert.ok(fs.existsSync(path.join(dir,'prepared.pending')));
});
test('F05 legacy foreign higher version cannot shadow the ledger-selected preparation', async()=>{
  const x=fixture(),first=x.driver();first.begin();await settle(first);
  const dir=path.join(x.staging,'accepted-'+x.ledger.read().metadataSha256),old=JSON.parse(fs.readFileSync(path.join(dir,'prepared.json'),'utf8'));
  fs.renameSync(dir,path.join(x.staging,'prepared-'+x.f.metadata.sha256));
  const bytes=Buffer.from('FOREIGN SYNTHETIC BYTES'),artifact=sha(bytes),other=path.join(x.staging,'prepared-'+artifact);fs.mkdirSync(other);
  const metadata={...JSON.parse(old.metadataJson),version:'9.0.0',sha256:artifact,artifactBytes:bytes.length};
  const metadataJson=JSON.stringify(metadata),record={...old,qualification:{...old.qualification,version:'9.0.0',sha256:artifact},bytes:bytes.length,metadataJson,metadataSha256:sha(metadataJson)};
  fs.writeFileSync(path.join(other,'prepared.json'),JSON.stringify(record));fs.writeFileSync(path.join(other,'muse_code_desktop_windows-9.0.0-full.nupkg'),bytes);
  const requests=x.f.requests.length,next=relaunch(x);next.begin();await settle(next);
  assert.equal(next.state().state,'restart-awaiting-approval');assert.equal((next.state() as {version:string}).version,'1.0.1');assert.equal(x.f.requests.length,requests);
});
