import { createHash, createPublicKey } from 'node:crypto';
import { UpdateAuthorityReadUnavailable } from './update-authority-read-error.js';
import { setTimeout as delay } from 'node:timers/promises';
import { authenticateWindowsUpdateMetadata, type AuthenticatedUpdateMetadata, type PublisherUpdateConfig } from './windows-update-workflow.js';
import { parseUpdateTrustAnchor } from './windows-update-signature.js';

/** Protected build configuration, never a renderer/profile/environment value. */
export interface GitHubUpdateSourceBase {
  readonly owner: string;
  readonly repository: string;
  readonly publisher: Pick<PublisherUpdateConfig, 'publicKeyPem' | 'issuer' | 'keyId' | 'maxArtifactBytes'>;
  /** Explicit owner-approved CDN path boundary; absent means no redirects accepted. */
  readonly cdn: { readonly host: 'release-assets.githubusercontent.com'; readonly pathPrefix: string } | null;
}
/** Legacy configurations remain Authenticode by default. Manifest mode must
 * explicitly carry a public SPKI identity and must not carry a certificate pin. */
export type GitHubUpdateSource = GitHubUpdateSourceBase & (
  { readonly publisherSignature?: 'authenticode'; readonly publisherCertificateSha256: string; readonly publisherKeySpkiSha256?: never } |
  { readonly publisherSignature: 'ed25519-manifest'; readonly publisherKeySpkiSha256: string; readonly publisherCertificateSha256?: never }
);
/** Internal package qualification retains its legacy certificateSha256 field;
 * only this mode-checked boundary maps the selected publisher identity to it. */
export function publisherIdentitySha256(s: GitHubUpdateSource): string {
  const pin = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v) && v !== '0'.repeat(64);
  const keySha = createHash('sha256').update(createPublicKey(s.publisher.publicKeyPem).export({ format: 'der', type: 'spki' })).digest('hex');
  if (s.publisherSignature === 'ed25519-manifest') {
    if (s.publisherCertificateSha256 !== undefined || !pin(s.publisherKeySpkiSha256) || s.publisherKeySpkiSha256 !== keySha) throw Error('manifest-public-spki-identity-invalid');
    return s.publisherKeySpkiSha256;
  }
  if ((s.publisherSignature !== undefined && s.publisherSignature !== 'authenticode') || s.publisherKeySpkiSha256 !== undefined ||
      !pin(s.publisherCertificateSha256) || s.publisherCertificateSha256 === keySha) throw Error('authenticode-certificate-identity-invalid');
  return s.publisherCertificateSha256;
}
export interface GitHubHop {
  readonly status: number;
  readonly url: string;
  readonly location?: string;
  readonly length: number;
  readonly encoding: 'identity';
  readonly body: AsyncIterable<Uint8Array>;
  readonly close: () => void;
}
/** MAIN-only raw TLS hop: no automatic redirects/auth/cookies/proxy inheritance.
 * Adapter must enforce normal certificate validation, abort and a total deadline
 * including the body. No production implementation is provisioned in this campaign. */
export type GitHubTransport = (url: string, cap: number, signal: AbortSignal) => Promise<GitHubHop>;
export class GitHubRateLimitError extends Error {
  constructor(readonly retryDelayMs?: number) { super('github-rate-limited'); }
}
export interface DiscoveryContext {
  readonly signal: AbortSignal;
  readonly current: () => boolean;
  readonly now: () => number;
  readonly currentTime?: () => Promise<number>;
  readonly rateLimitWait?: (waiting: boolean) => void;
  readonly installedVersion: string;
  readonly lastAcceptedVersion: string;
  /** MAIN-only exact receipt already accepted for preparation; revalidation is
   * not permission to download, prepare or restart without fresh consent. */
  readonly acceptedMetadataSha256?: string;
}
export const stableUpdateVersion = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v) && v.split('.').every(x => Number.isSafeInteger(Number(x)));
export function compareUpdateVersions(a: string, b: string): number {
  if (!stableUpdateVersion(a) || !stableUpdateVersion(b)) throw Error('unsupported-version');
  const aa = a.split('.').map(Number), bb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] < bb[i] ? -1 : 1;
  return 0;
}
export function validGitHubSource(s: GitHubUpdateSource | null): s is GitHubUpdateSource {
  try { return !!s && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(s.owner) &&
    /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/.test(s.repository) && !s.repository.includes('..') &&
    !!publisherIdentitySha256(s) && !!parseUpdateTrustAnchor(s.publisher.publicKeyPem) &&
    /^[a-z0-9][a-z0-9.-]{0,127}$/.test(s.publisher.issuer) && /^[A-Za-z0-9_-]{1,64}$/.test(s.publisher.keyId) &&
    Number.isSafeInteger(s.publisher.maxArtifactBytes) && s.publisher.maxArtifactBytes > 0 && s.publisher.maxArtifactBytes <= 2 * 1024 ** 3 &&
    (s.cdn === null || s.cdn.host === 'release-assets.githubusercontent.com' && /^\/github-production-release-asset\/[0-9]+\/$/.test(s.cdn.pathPrefix));
  } catch { return false; }
}
export const githubUpdateBinding = (s: GitHubUpdateSource, installedIdentity: string) => createHash('sha256').update(JSON.stringify([s, installedIdentity])).digest('hex');
const insist = (c: DiscoveryContext) => { if (c.signal.aborted || c.current() !== true) throw Error('update-context-stale'); };
function redirectAllowed(value: string, source: GitHubUpdateSource): boolean {
  if (!source.cdn || value.length > 4096 || /[\s\\]/.test(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === source.cdn.host && !u.username && !u.password && !u.port && !u.hash &&
      u.href === value && u.pathname.startsWith(source.cdn.pathPrefix) &&
      /^[A-Za-z0-9_-]+$/.test(u.pathname.slice(source.cdn.pathPrefix.length)) && !/%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(u.search);
  } catch { return false; }
}
/** Exactly zero API redirects / at most one approved asset redirect. CDN bytes
 * still require the independent signed metadata or artifact hash/length chain. */
export async function* readGitHubBytes(source: GitHubUpdateSource, transport: GitHubTransport, url: string,
  cap: number, asset: boolean, context: DiscoveryContext, manualAsset?: { version: string; kind: 'binding' | 'installer' }): AsyncGenerator<Uint8Array> {
  const api = `https://api.github.com/repos/${source.owner}/${source.repository}/releases/latest`;
  const prefix = `https://github.com/${source.owner}/${source.repository}/releases/download/v`;
  if (!validGitHubSource(source) || !Number.isSafeInteger(cap) || cap <= 0 || cap > (asset ? url.endsWith('.json') ? 128 * 1024 : source.publisher.maxArtifactBytes : 512 * 1024)) throw Error('request-boundary-invalid');
  if (manualAsset) {
    const name = manualAsset.kind === 'binding' ? 'muxcode-installer.json' : 'MuxCode-Desktop-Windows-Setup-x64.exe';
    if (!asset || !stableUpdateVersion(manualAsset.version) || url !== prefix + manualAsset.version + '/' + name) throw Error('request-boundary-invalid');
  } else if (asset ? !url.startsWith(prefix) || !/^\d+\.\d+\.\d+\/(?:muxcode-update\.json|muse_code_desktop_windows-\d+\.\d+\.\d+-full\.nupkg)$/.test(url.slice(prefix.length)) : url !== api) {
    throw Error('request-boundary-invalid');
  }
  let response: GitHubHop | undefined;
  try {
    insist(context); response = await transport(url, cap, context.signal); insist(context);
    if (response.url !== url) throw Error('response-url-invalid');
    if (response.status === 302) {
      if (!asset || !response.location || !redirectAllowed(response.location, source)) throw Error('redirect-blocked');
      const next = response.location; response.close(); response = undefined;
      insist(context); response = await transport(next, cap, context.signal); insist(context);
      if (response.url !== next) throw Error('response-url-invalid');
    }
    if (response.status !== 200 || response.encoding !== 'identity' || !Number.isSafeInteger(response.length) || response.length <= 0 || response.length > cap) throw Error('response-bounds-invalid');
    let count = 0;
    for await (const bytes of response.body) {
      insist(context);
      if (!(bytes instanceof Uint8Array) || (count += bytes.byteLength) > cap || count > response.length) throw Error('response-size-invalid');
      yield bytes;
      insist(context);
    }
    insist(context); if (count !== response.length) throw Error('response-truncated');
  } finally { response?.close(); }
}
async function collect(source: GitHubUpdateSource, transport: GitHubTransport, url: string, cap: number, asset: boolean, context: DiscoveryContext): Promise<Buffer> {
  const bytes: Buffer[] = [];
  for await (const chunk of readGitHubBytes(source, transport, url, cap, asset, context)) bytes.push(Buffer.from(chunk));
  return Buffer.concat(bytes);
}
export async function discoverGitHubUpdate(source: GitHubUpdateSource, transport: GitHubTransport, context: DiscoveryContext): Promise<AuthenticatedUpdateMetadata | { ok: false; reason: string }> {
  if (!validGitHubSource(source)) return { ok: false, reason: 'github-source-unconfigured' };
  // Snapshot public pins before crossing an asynchronous boundary.
  source = structuredClone(source);
  const api = `https://api.github.com/repos/${source.owner}/${source.repository}/releases/latest`;
  try {
    const readIndex = () => collect(source, transport, api, 512 * 1024, false, context);
    let raw: Buffer;
    try {
      raw = await readIndex();
    } catch (error) {
      if (!(error instanceof GitHubRateLimitError) || error.retryDelayMs === undefined || !context.rateLimitWait) throw error;
      insist(context);
      context.rateLimitWait(true);
      await delay(error.retryDelayMs, undefined, { signal: context.signal, ref: false });
      insist(context);
      context.rateLimitWait(false);
      raw = await readIndex();
    }
    const release = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (!release || typeof release !== 'object' || release.draft !== false || release.prerelease !== false ||
        typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v') || !stableUpdateVersion(release.tag_name.slice(1))) throw Error('release-unsupported');
    const version = release.tag_name.slice(1), base = `https://github.com/${source.owner}/${source.repository}`;
    if (release.html_url !== `${base}/releases/tag/v${version}` || !Array.isArray(release.assets) || release.assets.length < 2 || release.assets.length > 128) throw Error('release-identity-invalid');
    const directory = `${base}/releases/download/v${version}/`, metadataUrl = directory + 'muxcode-update.json';
    const expected = ['muxcode-update.json', `muse_code_desktop_windows-${version}-full.nupkg`];
    for (const asset of release.assets) {
      // Unrelated extras confer no trust and are never fetched. Bound names and
      // reject Windows/path/Unicode aliases or disguised required filenames even
      // when the legitimate mandatory pair is also present.
      const name = asset?.name;
      if (typeof name !== 'string' || name.length < 1 || name.length > 200 || name !== name.trim() ||
          !/^[\x20-\x7e]+$/.test(name) || /[\\/:%<>|"?*]/.test(name) || name.endsWith('.') || name === '..') throw Error('asset-name-invalid');
      // Exact checksum sidecars are ordinary ignored extras, not update assets.
      const checksum = expected.some(required => name === required + '.sha256' || name === required + '.sha512');
      if (!expected.includes(name) && expected.some(required => name.toLowerCase() === required ||
          !checksum && name.toLowerCase().startsWith(required + '.') || asset.browser_download_url === directory + required)) throw Error('asset-name-ambiguous');
    }
    for (const [i, name] of expected.entries()) {
      const matches = release.assets.filter((a: any) => a && a.name === name);
      if (matches.length !== 1) throw Error('asset-identity-invalid');
      const asset = matches[0];
      if (asset.browser_download_url !== directory + name || asset.state !== 'uploaded' ||
          asset.content_type !== (i === 0 ? 'application/json' : 'application/octet-stream') ||
          !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > (i === 0 ? 128 * 1024 : source.publisher.maxArtifactBytes)) throw Error('asset-identity-invalid');
    }
    const envelope = await collect(source, transport, metadataUrl, 128 * 1024, true, context);
    if (envelope.length !== release.assets.find((a: any) => a.name === expected[0]).size) throw Error('metadata-size-mismatch');
    const observedTime = context.currentTime ? await context.currentTime() : context.now();
    if (!context.current() || context.signal.aborted) throw Error('stale');
    const auth = authenticateWindowsUpdateMetadata(envelope, { ...source.publisher, metadataUrl, artifactDirectoryUrl: directory }, { ...context, now: () => observedTime });
    if (!auth.ok) return auth;
    if (auth.descriptor.version !== version || auth.descriptor.artifactBytes !== release.assets.find((a: any) => a.name === expected[1]).size) throw Error('asset-binding-mismatch');
    insist(context); return auth;
  } catch (error) {
    if (context.signal.aborted || !context.current()) return { ok: false, reason: 'update-context-stale' };
    if (error instanceof UpdateAuthorityReadUnavailable) throw error;
    return { ok: false, reason: error instanceof Error && error.message === 'github-rate-limited'
      ? 'github-rate-limited' : 'github-discovery-rejected' };
  }
}
