import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  WINDOWS_UPDATE_AVAILABILITY,
  inspectWindowsUpdateBytes,
  inspectWindowsUpdateDescriptor,
  inspectWindowsUpdateRestart,
  type WindowsUpdateBoundary,
  type WindowsUpdateDescriptor,
  type UpdateRestartSnapshot,
} from './windows-update-policy.js';

// Synthetic reserved example domains and bytes only. No network or application startup.
const boundary: WindowsUpdateBoundary = {
  metadataUrl: 'https://updates.example.test/muxcode/stable/metadata.json',
  artifactDirectoryUrl: 'https://artifacts.example.test/muxcode/stable/',
  maxArtifactBytes: 1024,
};
const bytes = Buffer.from('synthetic full-package bytes');
const descriptor: WindowsUpdateDescriptor = {
  packageId: 'muse_code_desktop_windows', platform: 'win32', arch: 'x64', channel: 'stable',
  version: '1.0.1', artifactUrl: `${boundary.artifactDirectoryUrl}muse_code_desktop_windows-1.0.1-full.nupkg`,
  artifactBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  mainSha256: createHash('sha256').update('TEST ONLY EXE').digest('hex'), expiresAt: 2000,
};
const inspect = (patch: Record<string, unknown> = {}, options: {
  responseUrl?: unknown; boundary?: WindowsUpdateBoundary | null; installed?: unknown; now?: number; floor?: unknown;
} = {}) => inspectWindowsUpdateDescriptor(
  { ...descriptor, ...patch }, options.responseUrl ?? boundary.metadataUrl,
  options.boundary === undefined ? boundary : options.boundary,
  options.installed ?? '1.0.0', options.now ?? 1000, options.floor ?? options.installed ?? '1.0.0',
);
const reason = (result: ReturnType<typeof inspect>) => result.ok ? 'unexpected-pass' : result.reason;

describe('REL-002 offline Windows update preflight', () => {
  it('stays disabled and cannot turn a preflight into authenticated update approval', () => {
    assert.equal(WINDOWS_UPDATE_AVAILABILITY.state, 'disabled');
    assert.equal(reason(inspect({}, { boundary: null })), 'trusted-boundary-unconfigured');
    assert.deepEqual(inspect(), { ok: true, scope: 'offline-preflight-only' });
    assert.equal(Object.isFrozen(WINDOWS_UPDATE_AVAILABILITY), true);
  });

  it('pins the exact metadata URL and rejects redirected or normalized substitutes', () => {
    for (const responseUrl of [
      'http://updates.example.test/muxcode/stable/metadata.json',
      'https://updates.example.test.evil.test/muxcode/stable/metadata.json',
      'https://updates.example.test@evil.test/muxcode/stable/metadata.json',
      'https://user:pass@updates.example.test/muxcode/stable/metadata.json',
      'https://UPDATES.example.test/muxcode/stable/metadata.json',
      'https://updates.example.test:443/muxcode/stable/metadata.json',
      'https://updates.example.test:444/muxcode/stable/metadata.json',
      'https://updates.example.test/muxcode/stable/../stable/metadata.json',
      'https://updates.example.test/muxcode/stable/%6detadata.json',
      `${boundary.metadataUrl}?token=synthetic`, `${boundary.metadataUrl}#fragment`,
      `${boundary.metadataUrl}\n`, 'https:\\updates.example.test\\muxcode\\stable\\metadata.json',
      'https://updates.example.test/muxcode/other/metadata.json', '',
    ]) assert.equal(reason(inspect({}, { responseUrl })), 'metadata-url-mismatch', responseUrl);
  });

  it('rejects invalid trusted configuration rather than broadening its boundary', () => {
    for (const patch of [
      { metadataUrl: 'http://updates.example.test/metadata.json' },
      { artifactDirectoryUrl: 'https://artifacts.example.test/muxcode/stable' },
      { artifactDirectoryUrl: 'https://artifacts.example.test/muxcode/../' },
      { maxArtifactBytes: 0 }, { maxArtifactBytes: Infinity }, { maxArtifactBytes: 1.5 },
      { maxArtifactBytes: 4 * 1024 * 1024 * 1024 + 1 },
    ]) assert.equal(reason(inspect({}, { boundary: { ...boundary, ...patch } })), 'invalid-trusted-boundary');
  });

  it('rejects foreign product, platform, architecture and non-stable channel', () => {
    for (const patch of [{ packageId: 'other' }, { platform: 'linux' }, { arch: 'arm64' }, { channel: 'beta' }])
      assert.equal(reason(inspect(patch)), 'incompatible-release');
    assert.equal(inspectWindowsUpdateDescriptor(null, boundary.metadataUrl, boundary, '1.0.0', 1000).ok, false);
  });

  it('uses numeric stable versions and rejects current version, downgrade and replay below the floor', () => {
    for (const version of ['1.0.0', '0.9.9']) assert.equal(reason(inspect({ version })), 'version-not-advanced');
    assert.equal(reason(inspect({}, { floor: '1.0.2' })), 'version-not-advanced');
    assert.equal(inspect({}, { floor: '1.0.1' }).ok, true, 'same pending version may retry after failure');
    assert.equal(inspect({ version: '1.0.10', artifactUrl: descriptor.artifactUrl.replace('1.0.1-', '1.0.10-') },
      { installed: '1.0.9' }).ok, true);
    for (const version of ['1.0', '1.0.01', 'v1.0.1', '1.0.1-beta', '1.0.1+build', '9007199254740992.0.0', '', 1001])
      assert.equal(reason(inspect({ version })), 'unsupported-version');
    assert.equal(reason(inspect({}, { installed: '0.1.0-beta.13.19-review' })), 'unsupported-version');
    assert.equal(reason(inspect({}, { floor: 'invalid' })), 'unsupported-version');
  });

  it('rejects stale metadata and unknown clocks', () => {
    for (const expiresAt of [1000, 999, 0, '2000', NaN, Infinity])
      assert.equal(reason(inspect({ expiresAt })), 'metadata-expired-or-invalid-clock');
    for (const now of [-1, NaN, Infinity, 0.1])
      assert.equal(reason(inspect({}, { now })), 'metadata-expired-or-invalid-clock');
  });

  it('pins artifact origin, directory and full-package name; rejects traversal and alternate targets', () => {
    for (const artifactUrl of [
      descriptor.artifactUrl.replace('https:', 'http:'),
      descriptor.artifactUrl.replace('artifacts.example.test', 'artifacts.example.test.evil.test'),
      descriptor.artifactUrl.replace('/stable/', '/stable-evil/'),
      descriptor.artifactUrl.replace('/stable/', '/stable/../stable/'),
      descriptor.artifactUrl.replace('/stable/', '/stable/%2e%2e/stable/'),
      `${descriptor.artifactUrl}?redirect=other`, `${descriptor.artifactUrl}#download`,
      descriptor.artifactUrl.replace('/stable/', '/stable/subdir/'),
      descriptor.artifactUrl.replace('-full.nupkg', '-delta.nupkg'),
      descriptor.artifactUrl.replace('1.0.1-', '1.0.2-'),
    ]) assert.equal(inspect({ artifactUrl }).ok, false, artifactUrl);
  });

  it('requires bounded exact byte counts and canonical SHA-256 metadata', () => {
    for (const artifactBytes of [0, -1, 1025, 1.5, '20', NaN, Infinity])
      assert.equal(reason(inspect({ artifactBytes })), 'artifact-size-invalid');
    for (const sha256 of ['', 'a'.repeat(40), 'g'.repeat(64), descriptor.sha256.toUpperCase(), null])
      assert.equal(reason(inspect({ sha256 })), 'artifact-digest-invalid');
  });

  it('detects same-length tampering, truncated bytes, invalid digests and oversized input', () => {
    assert.equal(inspectWindowsUpdateBytes(bytes, bytes.length, descriptor.sha256, 1024).ok, true);
    const tampered = Buffer.from(bytes); tampered[0] ^= 1;
    assert.equal(reason(inspectWindowsUpdateBytes(tampered, bytes.length, descriptor.sha256, 1024)), 'artifact-digest-mismatch');
    assert.equal(reason(inspectWindowsUpdateBytes(bytes.subarray(1), bytes.length, descriptor.sha256, 1024)), 'artifact-size-mismatch');
    assert.equal(reason(inspectWindowsUpdateBytes(bytes, bytes.length, descriptor.sha256, bytes.length - 1)), 'artifact-size-mismatch');
    assert.equal(reason(inspectWindowsUpdateBytes(bytes, bytes.length, 'z'.repeat(64), 1024)), 'artifact-digest-invalid');
    assert.equal(reason(inspectWindowsUpdateBytes(bytes, bytes.length, descriptor.sha256, NaN)), 'artifact-size-mismatch');
  });
});

const idle: UpdateRestartSnapshot = {
  known: true, activityEpoch: 7, dataRevision: 12, running: false, approvalPending: false,
  pendingSend: false, stopping: false, persistencePending: false,
};
const consent = { requested: true, activityEpoch: 7, dataRevision: 12 };

describe('REL-002 offline restart preflight', () => {
  it('requires explicit consent and a successful persistence barrier for the same idle revision', () => {
    assert.deepEqual(inspectWindowsUpdateRestart(idle, idle, consent, true), { ok: true, scope: 'offline-preflight-only' });
    assert.equal(reason(inspectWindowsUpdateRestart(idle, idle, { ...consent, requested: false }, true)), 'restart-not-requested');
    assert.equal(reason(inspectWindowsUpdateRestart(idle, idle, consent, false)), 'persistence-not-saved');
  });

  it('blocks all active, pending, stopping and unknown states before or after flushing', () => {
    for (const patch of [
      { known: false }, { running: true }, { approvalPending: true }, { pendingSend: true },
      { stopping: true }, { persistencePending: true }, { activityEpoch: NaN }, { dataRevision: -1 },
      { running: undefined },
    ]) {
      const changed = { ...idle, ...patch } as UpdateRestartSnapshot;
      assert.equal(reason(inspectWindowsUpdateRestart(changed, idle, consent, true)), 'work-not-provably-idle');
      assert.equal(reason(inspectWindowsUpdateRestart(idle, changed, consent, true)), 'work-not-provably-idle');
    }
  });

  it('invalidates old consent after owner/work/Stop changes even when the app becomes idle again', () => {
    assert.equal(reason(inspectWindowsUpdateRestart(idle, { ...idle, activityEpoch: 9 }, consent, true)), 'restart-consent-stale');
    assert.equal(reason(inspectWindowsUpdateRestart(idle, { ...idle, dataRevision: 13 }, consent, true)), 'restart-consent-stale');
    assert.equal(reason(inspectWindowsUpdateRestart(idle, idle, { ...consent, activityEpoch: 6 }, true)), 'restart-consent-stale');
    assert.equal(reason(inspectWindowsUpdateRestart(idle, idle, { ...consent, dataRevision: 11 }, true)), 'restart-consent-stale');
  });
});
