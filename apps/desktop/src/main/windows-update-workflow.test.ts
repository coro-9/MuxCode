import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { checkWindowsUpdate, type PublisherUpdateConfig, type UpdateContext, type UpdateTransport } from './windows-update-workflow.js';
import { checkConfiguredWindowsUpdate, httpsUpdateTransport } from './windows-update-https.js';

// TEST ONLY ephemeral keys; no fixture key is written to disk or production config.
const key = generateKeyPairSync('ed25519');
const wrong = generateKeyPairSync('ed25519');
const time = 1_800_000_000_000;
const artifact = Buffer.from('TEST ONLY synthetic package bytes; not an installer');
const config: PublisherUpdateConfig = {
  publicKeyPem: key.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  issuer: 'test-only.publisher', keyId: 'TEST_ONLY', metadataUrl: 'https://updates.example.test/stable.json',
  artifactDirectoryUrl: 'https://updates.example.test/packages/', maxArtifactBytes: 1024,
};
const metadata = () => ({ schema: 1, issuer: config.issuer, keyId: config.keyId,
  packageId: 'muse_code_desktop_windows', platform: 'win32', arch: 'x64', channel: 'stable', version: '1.0.1',
  artifactUrl: config.artifactDirectoryUrl + 'muse_code_desktop_windows-1.0.1-full.nupkg', artifactBytes: artifact.length,
  sha256: createHash('sha256').update(artifact).digest('hex'), mainSha256: createHash('sha256').update('TEST ONLY EXE').digest('hex'),
  issuedAt: time - 1000, expiresAt: time + 60_000 });
const context = (overrides: Partial<UpdateContext> = {}): UpdateContext => ({ installedVersion: '1.0.0',
  lastAcceptedVersion: '1.0.0', now: () => time, signal: new AbortController().signal, isCurrent: () => true, ...overrides });
const wire = (raw = Buffer.from(JSON.stringify(metadata())), signer = key.privateKey) =>
  Buffer.from(JSON.stringify({ metadata: raw.toString('base64'), signature: sign(null, raw, signer).toString('base64') }));
function feed(envelope = wire(), payload = artifact, response: Record<string, unknown> = {}) {
  const requests: string[] = [];
  const transport: UpdateTransport = async url => {
    requests.push(url);
    const bytes = requests.length === 1 ? envelope : payload;
    return { status: 200, url, redirected: false, ...response, body: (async function* () {
      for (let i = 0; i < bytes.length; i += 7) yield bytes.subarray(i, i + 7);
    })() };
  };
  return { transport, requests };
}
const reject = async (expected: string, envelope = wire(), cfg: PublisherUpdateConfig | null = config, ctx = context(), payload = artifact) => {
  const f = feed(envelope, payload);
  assert.deepEqual(await checkWindowsUpdate(cfg, f.transport, ctx), { ok: false, reason: expected });
  return f.requests;
};

test('offline workflow authenticates feed and streams exact artifact; receipt never permits install', async () => {
  const f = feed(); const result = await checkWindowsUpdate(config, f.transport, context());
  assert.equal(result.ok, true); if (!result.ok) return;
  assert.equal(result.installable, false); assert.equal(result.state, 'authenticated-artifact');
  assert.equal(result.sha256, metadata().sha256); assert.equal(result.artifactBytes, artifact.length);
  assert.deepEqual(f.requests, [config.metadataUrl, metadata().artifactUrl]);
});
test('production null anchor does not perform I/O', async () => {
  assert.deepEqual(await checkConfiguredWindowsUpdate(context()), { ok: false, reason: 'trust-anchor-unconfigured' });
  assert.equal((await reject('trust-anchor-unconfigured', wire(), null)).length, 0);
});
test('missing feed rejects before transport', async () => assert.equal((await reject('feed-unconfigured', wire(), { ...config, metadataUrl: '' })).length, 0));
test('private key cannot be an anchor', async () => { await reject('trust-anchor-invalid', wire(), { ...config, publicKeyPem: key.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }); });
test('wrong signer rejected before artifact', async () => assert.equal((await reject('metadata-signature-mismatch', wire(undefined, wrong.privateKey))).length, 1));
test('modified signed bytes cannot pass checksum-only', async () => {
  const w = JSON.parse(wire().toString()); w.metadata = Buffer.from(JSON.stringify({ ...metadata(), version: '9.0.0' })).toString('base64');
  await reject('metadata-signature-mismatch', Buffer.from(JSON.stringify(w)));
});
for (const signature of ['', 'AAAA', '!', 'A'.repeat(87) + '=']) test('malformed signature ' + JSON.stringify(signature.slice(0, 8)), async () => {
  const w = JSON.parse(wire().toString()); w.signature = signature;
  const result = await checkWindowsUpdate(config, feed(Buffer.from(JSON.stringify(w))).transport, context()); assert.equal(result.ok, false);
});
for (const [field, value, reason] of [
  ['issuer','other.publisher','publisher-identity-mismatch'], ['keyId','OTHER','publisher-identity-mismatch'],
  ['packageId','wrong','incompatible-release'], ['platform','linux','incompatible-release'], ['arch','arm64','incompatible-release'],
  ['channel','preview','incompatible-release'], ['version','01.0.1','unsupported-version'], ['version','1.0.0','version-not-advanced'],
  ['version','0.9.0','version-not-advanced'], ['version','1.0.1-beta','unsupported-version'],
  ['expiresAt',time,'metadata-expired-or-invalid-clock'], ['issuedAt',time + 1,'metadata-time-invalid'],
  ['expiresAt',time + 86400001,'metadata-time-invalid'], ['artifactBytes',0,'artifact-size-invalid'],
  ['artifactBytes',2048,'artifact-size-invalid'], ['sha256','f'.repeat(63),'artifact-digest-invalid'],
  ['artifactUrl','http://updates.example.test/packages/file.nupkg','artifact-url-mismatch'],
  ['artifactUrl','https://evil.example.test/packages/file.nupkg','artifact-url-mismatch'],
  ['artifactUrl','https://updates.example.test/packages/../file.nupkg','artifact-url-mismatch'],
  ['artifactUrl','https://updates.example.test/packages/%2e%2e/file.nupkg','artifact-url-mismatch'],
  ['artifactUrl','https://updates.example.test/packages/CON.nupkg','artifact-name-mismatch'],
  ['artifactUrl','https://updates.example.test/packages/sub/file.nupkg','artifact-name-mismatch'],
  ['schema',2,'metadata-schema-invalid'],
] as const) test(`signed metadata rejects ${field}=${value}`, async () => {
  const m = { ...metadata(), [field]: value };
  assert.equal((await reject(reason, wire(Buffer.from(JSON.stringify(m))))).length, 1);
});
test('same version as trusted high-water mark is replayed', async () => { await reject('version-replayed', wire(), config, context({ lastAcceptedVersion: '1.0.1' })); });
test('candidate below high-water mark is refused', async () => { await reject('version-not-advanced', wire(), config, context({ lastAcceptedVersion: '1.0.2' })); });
test('ambiguous duplicate signed JSON keys rejected', async () => { await reject('metadata-schema-invalid', wire(Buffer.from(JSON.stringify(metadata()).replace('{', '{"schema":1,')))); });
test('unknown signed field rejected', async () => { await reject('metadata-schema-invalid', wire(Buffer.from(JSON.stringify({ ...metadata(), trust: true })))); });
test('signed whitespace encoding rejected', async () => { await reject('metadata-schema-invalid', wire(Buffer.from(JSON.stringify(metadata(), null, 2)))); });
test('duplicate envelope keys rejected', async () => { await reject('envelope-invalid', Buffer.from(wire().toString().replace('{', '{"signature":"x",'))); });
test('oversized envelope bounded', async () => { await reject('envelope-size-invalid', Buffer.alloc(128 * 1024 + 1, 1)); });
test('malformed UTF8 signed metadata rejected', async () => { await reject('metadata-schema-invalid', wire(Buffer.from([0xc0, 0xaf]))); });
test('artifact checksum mismatch', async () => { await reject('artifact-digest-mismatch', wire(), config, context(), Buffer.alloc(artifact.length, 0)); });
test('artifact short body', async () => { await reject('artifact-size-mismatch', wire(), config, context(), artifact.subarray(1)); });
test('artifact long body', async () => { await reject('artifact-size-mismatch', wire(), config, context(), Buffer.concat([artifact, Buffer.from('x')])); });
for (const response of [{ status: 302 }, { redirected: true }, { url: config.metadataUrl + '/' }]) test('redirect/status identity ' + JSON.stringify(response), async () => {
  assert.deepEqual(await checkWindowsUpdate(config, feed(wire(), artifact, response).transport, context()), { ok: false, reason: 'response-identity-invalid' });
});
test('cancelled before discovery sends no request', async () => {
  const c = new AbortController(); c.abort(); assert.equal((await reject('update-context-stale', wire(), config, context({ signal: c.signal }))).length, 0);
});
test('owner/revision changes while metadata arrives reject stale result', async () => {
  let active = true; const f = feed();
  const t: UpdateTransport = async (...args) => { const r = await f.transport(...args); active = false; return r; };
  assert.deepEqual(await checkWindowsUpdate(config, t, context({ isCurrent: () => active })), { ok: false, reason: 'update-context-stale' });
  assert.equal(f.requests.length, 1);
});
test('lifetime cancelled during artifact stream returns no receipt', async () => {
  const c = new AbortController(); const f = feed();
  const t: UpdateTransport = async (...args) => { const r = await f.transport(...args); if (f.requests.length === 2) return { ...r, body: (async function* () { yield artifact.subarray(0, 1); c.abort(); yield artifact.subarray(1); })() }; return r; };
  assert.deepEqual(await checkWindowsUpdate(config, t, context({ signal: c.signal })), { ok: false, reason: 'update-context-stale' });
});
test('expiry during download refuses receipt', async () => { let calls = 0; await reject('metadata-expired-during-download', wire(), config, context({ now: () => calls++ === 0 ? time : time + 60000 })); });
test('transport failures disclose no exception/credential detail', async () => {
  assert.deepEqual(await checkWindowsUpdate(config, async () => { throw Error('PRIVATE transport detail'); }, context()), { ok: false, reason: 'update-transport-failed' });
});
test('mutable provisioning cannot change a check already underway', async () => {
  const cfg = { ...config }; const f = feed(); const t: UpdateTransport = async (...args) => { cfg.artifactDirectoryUrl = 'https://evil.example.test/'; return f.transport(...args); };
  assert.equal((await checkWindowsUpdate(cfg, t, context())).ok, true);
});
test('HTTPS transport rejects unsafe input without socket creation', async () => {
  for (const url of ['http://example.test/', 'https://u:p@example.test/', 'https://example.test:444/', 'https://example.test/%2e'])
    await assert.rejects(httpsUpdateTransport(url, 100, new AbortController().signal));
});
test('real HTTPS adapter is exercised through a socket-free request mock', async () => {
  const native = createRequire(process.cwd() + '/package.json')('node:https');
  let options: Record<string, unknown> = {};
  const m = mock.method(native, 'request', (_url: URL, opts: Record<string, unknown>) => {
    options = opts;
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    req.destroy = () => {};
    req.end = () => queueMicrotask(() => {
      const response = Object.assign(Readable.from([artifact]), { statusCode: 200, headers: { 'content-length': String(artifact.length) }, complete: true });
      req.emit('response', response);
    });
    return req;
  });
  try {
    const r = await httpsUpdateTransport(config.metadataUrl, artifact.length, context().signal);
    const chunks: Uint8Array[] = []; for await (const b of r.body) chunks.push(b);
    assert.deepEqual(Buffer.concat(chunks), artifact); assert.equal(options.rejectUnauthorized, true); assert.equal(options.agent, false);
  } finally { m.mock.restore(); }
});

for (const bad of [
  { statusCode: 302, headers: {} },
  { statusCode: 200, headers: { 'content-encoding': 'gzip' } },
  { statusCode: 200, headers: { 'content-length': '9999' } },
  { statusCode: 200, headers: { 'content-length': '01' } },
]) test('HTTPS adapter rejects response ' + JSON.stringify(bad), async () => {
  const native = createRequire(process.cwd() + '/package.json')('node:https');
  const m = mock.method(native, 'request', () => {
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    req.destroy = () => {};
    req.end = () => queueMicrotask(() => req.emit('response', Object.assign(Readable.from([artifact]), { ...bad, complete: true })));
    return req;
  });
  try { await assert.rejects(httpsUpdateTransport(config.metadataUrl, artifact.length, context().signal)); }
  finally { m.mock.restore(); }
});
test('stale response closes the transport without reading its body', async () => {
  let active = true, closed = false;
  const f = feed(); const t: UpdateTransport = async (...args) => { const r = await f.transport(...args); active = false; return { ...r, close: () => { closed = true; } }; };
  assert.equal((await checkWindowsUpdate(config, t, context({ isCurrent: () => active }))).ok, false);
  assert.equal(closed, true);
});
