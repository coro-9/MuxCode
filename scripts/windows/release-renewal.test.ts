import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import type { GitHubUpdateSource } from '../../apps/desktop/src/main/github-update-discovery.js';
import { authenticateWindowsUpdateMetadata } from '../../apps/desktop/src/main/windows-update-workflow.js';
import { prepareReleaseRenewal, renewReleaseMetadata } from './release-renewal.js';

const day = 86400000;
const issuedAt = 1_800_000_000_000;
const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const raw = (object: unknown) => Buffer.from(JSON.stringify(object));
function fixture() {
  const root = generateKeyPairSync('ed25519');
  const leaf = generateKeyPairSync('ed25519');
  const pem = (pair: typeof leaf) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const rootPem = pem(root);
  const publisher = { issuer: 'fixture', keyId: 'fixture-key', publicKeyPem: pem(leaf), maxArtifactBytes: 1 << 20 };
  const source: GitHubUpdateSource = { owner: 'fixture', repository: 'test', publisher, cdn: null,
    publisherSignature: 'ed25519-manifest', publisherKeySpkiSha256: digest(leaf.publicKey.export({ type: 'spki', format: 'der' })) };
  const directory = 'https://github.com/fixture/test/releases/download/v1.0.3/';
  const metadata = { schema: 1, issuer: publisher.issuer, keyId: publisher.keyId,
    packageId: 'muse_code_desktop_windows', platform: 'win32', arch: 'x64', channel: 'stable', version: '1.0.3',
    mainSha256: '1'.repeat(64), artifactUrl: directory + 'muse_code_desktop_windows-1.0.3-full.nupkg',
    artifactBytes: 777, sha256: '2'.repeat(64), issuedAt, expiresAt: issuedAt + day };
  const policy = { schema: 1, issuer: publisher.issuer, revision: 6, issuedAt, expiresAt: issuedAt + day * 7,
    keys: [{ keyId: publisher.keyId, publicKeyPem: publisher.publicKeyPem, notBefore: issuedAt,
      notAfter: issuedAt + 7 * day, state: 'active' }], revokedMetadata: [] as string[] };
  const envelope = (field: string, value: object, pair: typeof leaf) => raw({
    [field]: raw(value).toString('base64'), signature: sign(null, raw(value), pair.privateKey).toString('base64'),
  });
  const original = envelope('metadata', metadata, leaf);
  const head = { originalEnvelope: original, currentEnvelope: original, tag: 'v1.0.3', currentPolicy: '' };
  const grant = { originalEnvelopeSha256: digest(original), policyRevision: 6, policySha256: '' };
  function updatePolicy() {
    head.currentPolicy = envelope('policy', policy, root).toString('utf8');
    grant.policySha256 = digest(raw(policy));
  }
  updatePolicy();
  const now = issuedAt + day / 2;
  const capability = { keyId: publisher.keyId, publicKeyPem: publisher.publicKeyPem,
    sign: async (bytes: Uint8Array) => sign(null, bytes, leaf.privateKey) };
  const prepare = (at = now) => prepareReleaseRenewal(source, rootPem, grant, head, at);
  const renew = () => renewReleaseMetadata(source, rootPem, () => ({ grant, head }), capability, () => now);
  return { metadata, directory, publisher, source, rootPem, policy, updatePolicy, original, head, grant, now,
    capability, prepare, renew, signed: (body: object) => envelope('metadata', body, leaf) };
}

test('renewal authenticates with the shipped 1.0.2 verifier and remains an exact 24-hour statement', async () => {
  const f = fixture();
  const bytes = await f.renew();
  const config = { ...f.publisher, metadataUrl: f.directory + 'muxcode-update.json', artifactDirectoryUrl: f.directory };
  const context = { installedVersion: '1.0.2', lastAcceptedVersion: '1.0.2', now: () => f.now };
  const offer = authenticateWindowsUpdateMetadata(bytes, config, context);
  assert.equal(offer.ok, true);
  const expected = { ...f.metadata, issuedAt: f.now, expiresAt: f.now + day };
  assert.deepEqual(JSON.parse(Buffer.from(JSON.parse(bytes.toString()).metadata, 'base64').toString()), expected);
  assert.equal(authenticateWindowsUpdateMetadata(bytes, config, { ...context, now: () => f.now + day }).ok, false);
  const replay = authenticateWindowsUpdateMetadata(bytes, config, { ...context,
    lastAcceptedVersion: '1.0.3', acceptedMetadataSha256: digest(raw(f.metadata)) });
  assert.deepEqual(replay, { ok: false, reason: 'version-replayed' });
});
test('key and policy validity bound issuance even at the end of the cycle', () => {
  const f = fixture();
  f.policy.keys[0]!.notAfter = f.now + day / 1.5;
  f.updatePolicy();
  assert.equal(JSON.parse(f.prepare().toString()).expiresAt, f.policy.keys[0]!.notAfter);
  f.policy.expiresAt = f.now + day / 1.75;
  f.policy.expiresAt = Math.floor(f.policy.expiresAt);
  f.updatePolicy();
  assert.equal(JSON.parse(f.prepare().toString()).expiresAt, f.policy.expiresAt);
  assert.throws(() => f.prepare(f.policy.expiresAt));
});
test('refuses a forgery, revoked key or any known revoked statement', async () => {
  for (const change of ['corrupt', 'wrong-policy-root', 'key', 'original', 'current', 'proposed']) {
    const f = fixture();
    f.head.currentEnvelope = f.signed({ ...f.metadata, issuedAt: f.now - 2000, expiresAt: f.now + 1000 });
    if (change === 'corrupt') f.head.currentEnvelope[3] ^= 1;
    if (change === 'key') f.policy.keys[0]!.state = 'revoked';
    if (change === 'original') f.policy.revokedMetadata.push(digest(raw(f.metadata)));
    if (change === 'current') f.policy.revokedMetadata.push(digest(Buffer.from(JSON.parse(f.head.currentEnvelope.toString()).metadata, 'base64')));
    if (change === 'proposed') f.policy.revokedMetadata.push(digest(f.prepare()));
    f.updatePolicy();
    if (change === 'wrong-policy-root') f.head.currentPolicy = fixture().head.currentPolicy;
    await assert.rejects(f.renew(), undefined, change);
  }
});
test('refuses substituted package, release, digest, grant and asset URL', () => {
  const f = fixture();
  for (const [field, value] of Object.entries({ artifactBytes: 300, sha256: 'f'.repeat(64),
    mainSha256: 'e'.repeat(64), version: '1.0.4', artifactUrl: f.metadata.artifactUrl.replace('/fixture/', '/outside/') })) {
    f.head.currentEnvelope = f.signed({ ...f.metadata, [field]: value });
    assert.throws(() => f.prepare(), undefined, field);
  }
  f.head.currentEnvelope = f.original;
  f.head.tag = 'v1.0.4';
  assert.throws(() => f.prepare());
  f.head.tag = 'v1.0.3';
  f.grant.originalEnvelopeSha256 = '0'.repeat(64);
  assert.throws(() => f.prepare());
});
test('rejects concurrent revisions, withdrawals and newer public envelopes during signing', async () => {
  for (const changed of ['policy', 'withdrawn', 'head']) {
    const f = fixture(), signBytes = f.capability.sign;
    f.capability.sign = async bytes => {
      if (changed === 'withdrawn') f.grant.originalEnvelopeSha256 = '';
      if (changed === 'policy') { f.policy.revision++; f.grant.policyRevision++; f.updatePolicy(); }
      if (changed === 'head') f.head.currentEnvelope = f.signed({ ...f.metadata, issuedAt: f.now - 5000, expiresAt: f.now + 100 });
      return signBytes(bytes);
    };
    await assert.rejects(f.renew(), undefined, changed);
  }
});
