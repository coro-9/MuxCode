// TEST ONLY. Ephemeral signer stays in memory. Synthetic bytes are not a package,
// installer, publisher identity, credential or authorization to redistribute.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { pathToFileURL } from 'node:url';
import { AppUpdateController, type AppUpdateDependencies, type ManualUpdateAdapter, type UpdateQualification } from './app-updates.js';
import { type GitHubHop, type GitHubTransport, type GitHubUpdateSource } from './github-update-discovery.js';
import { installedUpdateBinding } from './installed-update-binding.js';
import type { UpdateSecurityRecord, UpdateSecurityLedger } from './update-security-ledger.js';
export function updateFixture() {
  const keys = generateKeyPairSync('ed25519'), time = 1_800_000_000_000;
  const source: GitHubUpdateSource = { owner: 'TEST-ONLY', repository: 'offline-fixture', publisher: {
    publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(), issuer: 'test-only.publisher', keyId: 'TEST_ONLY', maxArtifactBytes: 4096,
  }, publisherCertificateSha256: 'c'.repeat(64), cdn: { host: 'release-assets.githubusercontent.com', pathPrefix: '/github-production-release-asset/123/' } };
  const rows = [
    { path: 'muse_code_desktop_windows.nuspec', data: Buffer.from('<package><metadata><id>muse_code_desktop_windows</id><version>1.0.1</version></metadata></package>') },
    { path: 'lib/net45/muxcode.exe', data: Buffer.from('TEST ONLY NOT A PE; NOT AN INSTALLER') },
  ];
  // Deterministic stored ZIP, matching the existing qualifier's synthetic model.
  const local: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  for (const row of rows) {
    const name = Buffer.from(row.path), data = row.data; let crc = 0xffffffff;
    for (const b of data) { crc ^= b; for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } crc = (crc ^ 0xffffffff) >>> 0;
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50); head.writeUInt16LE(20,4); head.writeUInt32LE(crc,14); head.writeUInt32LE(data.length,18); head.writeUInt32LE(data.length,22); head.writeUInt16LE(name.length,26);
    const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50); dir.writeUInt16LE(20,4); dir.writeUInt16LE(20,6); dir.writeUInt32LE(crc,16); dir.writeUInt32LE(data.length,20); dir.writeUInt32LE(data.length,24); dir.writeUInt16LE(name.length,28); dir.writeUInt32LE(offset,42);
    local.push(head,name,data); central.push(dir,name); offset += head.length + name.length + data.length;
  }
  const directoryBytes = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(rows.length,8); end.writeUInt16LE(rows.length,10); end.writeUInt32LE(directoryBytes.length,12); end.writeUInt32LE(offset,16);
  const payload = Buffer.concat([...local,directoryBytes,end]);
  const base = 'https://github.com/TEST-ONLY/offline-fixture', directory = base + '/releases/download/v1.0.1/';
  const metadata: any = { schema: 1, issuer: source.publisher.issuer, keyId: source.publisher.keyId, packageId: 'muse_code_desktop_windows',
    platform: 'win32', arch: 'x64', channel: 'stable', version: '1.0.1', artifactUrl: directory + 'muse_code_desktop_windows-1.0.1-full.nupkg',
    artifactBytes: payload.length, sha256: createHash('sha256').update(payload).digest('hex'),
    mainSha256: createHash('sha256').update(rows[1].data).digest('hex'), issuedAt: time - 1000, expiresAt: time + 60_000 };
  const f = { now: time, metadata, payload, requests: [] as string[], effects: [] as string[], disposed: 0, staged: [] as Buffer[], live: true,
    encode: (m: any) => { const raw = Buffer.from(JSON.stringify(m)); return Buffer.from(JSON.stringify({ metadata: raw.toString('base64'), signature: sign(null, raw, keys.privateKey).toString('base64') })); },
    envelope: undefined as Buffer | undefined, releaseHint: undefined as any, modifyHop: undefined as ((hop: GitHubHop, url: string) => GitHubHop) | undefined,
    beforeHop: undefined as ((url: string) => Promise<void>) | undefined, qualifyPatch: {} as Partial<UpdateQualification>, idle: true, saved: true, activityChanged: false,
  };
  const release = () => ({ draft: false, prerelease: false, tag_name: 'v1.0.1', html_url: base + '/releases/tag/v1.0.1',
    body: '<script>REMOTE NOTES MUST NEVER RENDER</script>', assets: [
      { name: 'muxcode-update.json', state: 'uploaded', content_type: 'application/json', size: (f.envelope ?? f.encode(f.metadata)).length, browser_download_url: directory + 'muxcode-update.json' },
      { name: 'muse_code_desktop_windows-1.0.1-full.nupkg', state: 'uploaded', content_type: 'application/octet-stream', size: f.metadata.artifactBytes, browser_download_url: metadata.artifactUrl },
    ] });
  const transport: GitHubTransport = async (url, _cap, signal) => {
    f.requests.push(url); await f.beforeHop?.(url);
    const bytes = url.startsWith('https://api.github.com/') ? Buffer.from(JSON.stringify(f.releaseHint ?? release())) : url.endsWith('muxcode-update.json') ? f.envelope ?? f.encode(f.metadata) : f.payload;
    const hop: GitHubHop = { status: 200, url, length: bytes.length, encoding: 'identity', close: () => { f.disposed++; }, body: (async function* () {
      for (let i = 0; i < bytes.length; i += 7) { if (signal.aborted) throw Error('aborted'); yield bytes.subarray(i, i + 7); }
    })() }; return f.modifyHop?.(hop, url) ?? hop;
  };
  const adapter: ManualUpdateAdapter = { identity: { installed: true, version: '1.0.0', installationId: 'TEST_ONLY_INSTALL', packageId: 'muse_code_desktop_windows', platform: 'win32', arch: 'x64', channel: 'stable', certificateSha256: source.publisherCertificateSha256 }, manualQuarantine: true, autoApplyOnLaunch: false,
    actionable: () => f.live,
    async quarantine(current) { if (!current()) throw Error('stale'); f.effects.push('quarantine'); return {
      async write(bytes) { if (!current()) throw Error('stale'); f.staged.push(Buffer.from(bytes)); },
      async qualify(receipt, valid) {
        if (!valid()) throw Error('stale'); f.effects.push('qualify');
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(),'TEST-ONLY-qualified-update-')),'muse_code_desktop_windows-1.0.1-full.nupkg');
        fs.writeFileSync(file,Buffer.concat(f.staged));
        // Test runner cwd is the isolated source tree. Preserve the existing ESM
        // qualifier/CLI module unchanged rather than rebundling its top-level await.
        const { qualifyUpdatePackage } = await import(pathToFileURL(path.join(process.cwd(),'scripts/windows/qualify-update-package.mjs')).href);
        const result = await qualifyUpdatePackage(file,{ schema:1,packageId:'muse_code_desktop_windows',platform:'win32',arch:'x64',version:'1.0.1',installedVersion:'1.0.0',sourceManifestSha256:'a'.repeat(64),files:rows.map(r=>({path:r.path,bytes:r.data.length,sha256:createHash('sha256').update(r.data).digest('hex')})) });
        if (!valid() || result.status !== 'OFFLINE_INVENTORY_MATCH' || result.installable !== false || result.windowsSignature !== 'NOT_VERIFIED') throw Error('fixture-package-qualification');
        f.effects.push('offline-inventory-matched');
        // Certificate binding is deliberately simulated; no Windows signing claim.
        return { ...receipt.descriptor, certificateSha256: source.publisherCertificateSha256, ...f.qualifyPatch };
      },
      async discard() { f.effects.push('discard'); f.staged.length = 0; },
    }; },
    async prepareInstall(_q, current) { if (!current()) throw Error('stale'); f.effects.push('fake-prepare-install'); },
    async lockRestart(current) { if (!current()) throw Error('stale'); f.effects.push('lock'); let flushed = false; return {
      snapshot: () => ({ known: true, activityEpoch: flushed && f.activityChanged ? 2 : 1, dataRevision: 1, running: !f.idle, approvalPending: false, pendingSend: false, stopping: false, persistencePending: false }),
      async flush() { flushed = true; f.effects.push('flush'); return f.saved; }, restartNow() { if (!current()) throw Error('stale'); f.effects.push('fake-restart'); }, release() { f.effects.push('unlock'); },
    }; },
  };
  let record: UpdateSecurityRecord = { revision: 0, binding: installedUpdateBinding(source, adapter.identity), version: '1.0.0', metadataSha256: '0'.repeat(64), clock: time - 1 };
  const ledger: UpdateSecurityLedger = { read: () => ({ ...record }), commit(previous, next) { if (JSON.stringify(previous) !== JSON.stringify(record)) throw Error('ledger-race'); record = { ...next, revision: record.revision + 1 }; return { ...record }; } };
  const deps: AppUpdateDependencies = { source, transport, adapter, ledger, clock: () => f.now };
  return Object.assign(f, { source, adapter, ledger, deps, release, transport, controller: new AppUpdateController(deps), setRecord: (next: UpdateSecurityRecord) => { record = next; } });
}
