import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Offline preflight only. These checks do not authenticate metadata, authorize a
 * download, or call Electron/Squirrel. No trusted release feed or publisher has
 * been configured. A future MAIN integration must verify signed metadata and
 * the Windows publisher independently before using any result here.
 */
export const WINDOWS_UPDATE_AVAILABILITY = Object.freeze({
  state: 'disabled' as const,
  reason: 'trusted-release-not-configured' as const,
  message: 'Automatic updates are unavailable until a trusted Windows release channel is configured.',
});

const PACKAGE_ID = 'muse_code_desktop_windows';
const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024 * 1024;

export interface WindowsUpdateBoundary {
  /** Exact canonical HTTPS URL from reviewed build configuration, never IPC. */
  readonly metadataUrl: string;
  /** Canonical HTTPS directory, including trailing slash, from the same config. */
  readonly artifactDirectoryUrl: string;
  readonly maxArtifactBytes: number;
}

export interface WindowsUpdateDescriptor {
  readonly packageId: typeof PACKAGE_ID;
  readonly platform: 'win32';
  readonly arch: 'x64';
  readonly channel: 'stable';
  readonly version: string;
  /** Ed25519-bound SHA-256 of the extracted lib/net45/muxcode.exe payload; in
   * ed25519-manifest mode this replaces Authenticode as the binary pin. */
  readonly mainSha256: string;
  readonly artifactUrl: string;
  readonly artifactBytes: number;
  readonly sha256: string;
  readonly expiresAt: number;
}

export type UpdateCheck =
  | { readonly ok: false; readonly reason: string }
  | { readonly ok: true; readonly scope: 'offline-preflight-only' };

const refused = (reason: string): UpdateCheck => ({ ok: false, reason });
const checked = (): UpdateCheck => ({ ok: true, scope: 'offline-preflight-only' });

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** URL normalization must not silently turn an untrusted spelling into a pin. */
function canonicalHttps(value: unknown): URL | undefined {
  if (typeof value !== 'string' || /[\s\\%]/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
        url.hash || url.search || url.port || url.href !== value) return;
    return url;
  } catch { return; }
}

/** Public 1.0 stable versions only; no beta/dev, coercion, leading zero or overflow. */
function stableVersion(value: unknown): readonly number[] | undefined {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return;
  const parts = value.split('.').map(Number);
  if (!parts.every(Number.isSafeInteger)) return;
  return parts;
}

function compareVersions(left: readonly number[], right: readonly number[]): number {
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

/**
 * A matching origin/hash is not publisher authentication. The descriptor is a
 * local preflight contract, not a claimed wire format for Squirrel RELEASES.
 * lastAcceptedVersion must eventually come from durable trusted MAIN state;
 * this helper neither reads nor writes a profile or replay ledger.
 */
export function inspectWindowsUpdateDescriptor(
  descriptor: unknown,
  responseUrl: unknown,
  boundary: WindowsUpdateBoundary | null,
  installedVersion: unknown,
  now: number,
  lastAcceptedVersion: unknown = installedVersion,
): UpdateCheck {
  if (!boundary) return refused('trusted-boundary-unconfigured');
  const metadata = canonicalHttps(boundary.metadataUrl);
  const directory = canonicalHttps(boundary.artifactDirectoryUrl);
  if (!metadata || !directory || !directory.pathname.endsWith('/') ||
      !Number.isSafeInteger(boundary.maxArtifactBytes) || boundary.maxArtifactBytes <= 0 ||
      boundary.maxArtifactBytes > MAX_ARTIFACT_BYTES) return refused('invalid-trusted-boundary');
  // A redirected metadata response is not silently accepted, even on the same host.
  const response = canonicalHttps(responseUrl);
  if (!response || response.href !== metadata.href) return refused('metadata-url-mismatch');
  if (!isRecord(descriptor)) return refused('invalid-descriptor');
  if (descriptor.packageId !== PACKAGE_ID || descriptor.platform !== 'win32' ||
      descriptor.arch !== 'x64' || descriptor.channel !== 'stable') return refused('incompatible-release');
  const installed = stableVersion(installedVersion);
  const candidate = stableVersion(descriptor.version);
  const floor = stableVersion(lastAcceptedVersion);
  if (!installed || !candidate || !floor) return refused('unsupported-version');
  if (compareVersions(candidate, installed) <= 0 || compareVersions(candidate, floor) < 0)
    return refused('version-not-advanced');
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(descriptor.expiresAt) ||
      (descriptor.expiresAt as number) <= now) return refused('metadata-expired-or-invalid-clock');
  const artifact = canonicalHttps(descriptor.artifactUrl);
  if (!artifact || artifact.origin !== directory.origin ||
      !artifact.pathname.startsWith(directory.pathname)) return refused('artifact-url-mismatch');
  const filename = artifact.pathname.slice(directory.pathname.length);
  // Only one full package directly in the pinned directory. Delta packages and
  // alternate filenames require separate installed compatibility qualification.
  if (filename !== `${PACKAGE_ID}-${descriptor.version}-full.nupkg`)
    return refused('artifact-name-mismatch');
  if (!Number.isSafeInteger(descriptor.artifactBytes) || (descriptor.artifactBytes as number) <= 0 ||
      (descriptor.artifactBytes as number) > boundary.maxArtifactBytes)
    return refused('artifact-size-invalid');
  if (typeof descriptor.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(descriptor.sha256) ||
      typeof descriptor.mainSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(descriptor.mainSha256))
    return refused('artifact-digest-invalid');
  return checked();
}

/** Exact downloaded bytes only; does not open paths, extract, install, or confer trust. */
export function inspectWindowsUpdateBytes(
  bytes: Uint8Array,
  expectedBytes: unknown,
  expectedSha256: unknown,
  maxBytes: number,
): UpdateCheck {
  if (!(bytes instanceof Uint8Array) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 ||
      maxBytes > MAX_ARTIFACT_BYTES || !Number.isSafeInteger(expectedBytes) ||
      (expectedBytes as number) <= 0 || (expectedBytes as number) > maxBytes ||
      bytes.byteLength !== expectedBytes) return refused('artifact-size-mismatch');
  if (typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256))
    return refused('artifact-digest-invalid');
  const actual = createHash('sha256').update(bytes).digest();
  return timingSafeEqual(actual, Buffer.from(expectedSha256, 'hex'))
    ? checked() : refused('artifact-digest-mismatch');
}

export interface UpdateRestartSnapshot {
  /** MAIN aggregate must be known; renderer-only activity is insufficient. */
  readonly known: boolean;
  /** Increment for every work/approval/Stop/owner change, including busy -> idle. */
  readonly activityEpoch: number;
  readonly dataRevision: number;
  readonly running: boolean;
  readonly approvalPending: boolean;
  readonly pendingSend: boolean;
  readonly stopping: boolean;
  readonly persistencePending: boolean;
}

export interface UpdateRestartConsent {
  /** Explicit current owner action, captured by trusted MAIN; never default true. */
  readonly requested: boolean;
  readonly activityEpoch: number;
  readonly dataRevision: number;
}

function idle(snapshot: UpdateRestartSnapshot): boolean {
  return snapshot?.known === true && Number.isSafeInteger(snapshot.activityEpoch) &&
    snapshot.activityEpoch >= 0 && Number.isSafeInteger(snapshot.dataRevision) &&
    snapshot.dataRevision >= 0 && snapshot.running === false && snapshot.approvalPending === false &&
    snapshot.pendingSend === false && snapshot.stopping === false && snapshot.persistencePending === false;
}

/**
 * Recheck after the persistence barrier. This is a predicate, never a restart
 * permit: future MAIN wiring must hold the new-work admission interlock through
 * final revalidation and synchronous updater dispatch, and independently prove
 * artifact/publisher trust. No Stop, revocation or flush can be skipped here.
 */
export function inspectWindowsUpdateRestart(
  beforeFlush: UpdateRestartSnapshot,
  afterFlush: UpdateRestartSnapshot,
  consent: UpdateRestartConsent,
  persistenceSaved: boolean,
): UpdateCheck {
  if (!consent || consent.requested !== true) return refused('restart-not-requested');
  if (!idle(beforeFlush) || !idle(afterFlush)) return refused('work-not-provably-idle');
  if (persistenceSaved !== true) return refused('persistence-not-saved');
  if (consent.activityEpoch !== beforeFlush.activityEpoch || consent.dataRevision !== beforeFlush.dataRevision ||
      beforeFlush.activityEpoch !== afterFlush.activityEpoch || beforeFlush.dataRevision !== afterFlush.dataRevision)
    return refused('restart-consent-stale');
  return checked();
}
