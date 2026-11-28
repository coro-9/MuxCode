import { createHash } from 'node:crypto';
import { inspectWindowsUpdateSignature, parseUpdateTrustAnchor } from './windows-update-signature.js';
import { inspectWindowsUpdateDescriptor, type WindowsUpdateDescriptor } from './windows-update-policy.js';

export interface PublisherUpdateConfig {
  readonly publicKeyPem: string;
  readonly issuer: string;
  readonly keyId: string;
  readonly metadataUrl: string;
  readonly artifactDirectoryUrl: string;
  readonly maxArtifactBytes: number;
}
export interface UpdateResponse {
  readonly status: number;
  readonly url: string;
  readonly redirected: boolean;
  readonly body: AsyncIterable<Uint8Array>;
  readonly close?: () => void;
}
/** Transport must enforce TLS, no redirects, a total deadline and byte cap.
 * The workflow independently rechecks response identity and streamed byte count. */
export type UpdateTransport = (url: string, maxBytes: number, signal: AbortSignal) => Promise<UpdateResponse>;
export interface UpdateContext {
  readonly installedVersion: string;
  /** Durable MAIN-owned high-water mark; no renderer/profile override accepted. */
  readonly lastAcceptedVersion: string;
  readonly signal: AbortSignal;
  readonly now: () => number;
  /** Revalidate the captured MAIN lifetime/owner/revision after every await. */
  readonly isCurrent: () => boolean;
}
export type UpdateWorkflowResult =
  | { readonly ok: false; readonly reason: string }
  | { readonly ok: true; readonly state: 'authenticated-artifact'; readonly installable: false;
      readonly version: string; readonly sha256: string; readonly artifactBytes: number;
      readonly issuer: string; readonly keyId: string; readonly metadataSha256: string };

const MAX_ENVELOPE_BYTES = 128 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_VALIDITY_MS = 24 * 60 * 60 * 1000;
const fields = ['schema','issuer','keyId','packageId','platform','arch','channel','version','mainSha256','artifactUrl','artifactBytes','sha256','issuedAt','expiresAt'];
const fail = (reason: string): UpdateWorkflowResult => ({ ok: false, reason });
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

function https(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\%]/.test(value)) return;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,}$/.test(u.hostname) ||
        u.username || u.password || u.port || u.search || u.hash || u.href !== value) return;
    return u;
  } catch { return; }
}

function canonicalJson(bytes: Uint8Array): Record<string, unknown> | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    // Reject duplicate keys, BOM, whitespace, numeric coercions and ambiguous
    // encodings. The signed protocol is exactly UTF-8 JSON.stringify(object).
    if (!record(value) || !Buffer.from(JSON.stringify(value)).equals(Buffer.from(bytes))) return;
    return value;
  } catch { return; }
}
function base64(value: unknown, max: number): Buffer | undefined {
  if (typeof value !== 'string' || value.length > Math.ceil(max / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length > 0 && bytes.length <= max && bytes.toString('base64') === value ? bytes : undefined;
}

/** Actual two-request authenticated discovery + streamed artifact trust workflow.
 * No files, extraction, installer, process, persistence or restart side effects.
 * A successful receipt is NOT a Windows publisher/signature or install permit.
 * Injection is MAIN-only for offline qualification. Production must use the
 * source-pinned wrapper in windows-update-https, never values received over IPC. */
export async function checkWindowsUpdate(
  provisioned: Readonly<PublisherUpdateConfig> | null,
  transport: UpdateTransport,
  context: UpdateContext,
): Promise<UpdateWorkflowResult> {
  if (!provisioned?.publicKeyPem) return fail('trust-anchor-unconfigured');
  const config = { ...provisioned }; // caller mutation during await cannot widen trust
  const anchor = parseUpdateTrustAnchor(config.publicKeyPem);
  if (!anchor || anchor.export({ type: 'spki', format: 'pem' }).toString().trim() !== config.publicKeyPem.trim()) return fail('trust-anchor-invalid');
  if (!config.metadataUrl || !config.artifactDirectoryUrl) return fail('feed-unconfigured');
  if (!https(config.metadataUrl) || !https(config.artifactDirectoryUrl)?.pathname.endsWith('/') ||
      !/^[a-z0-9][a-z0-9.-]{0,127}$/.test(config.issuer) || !/^[A-Za-z0-9_-]{1,64}$/.test(config.keyId) ||
      !Number.isSafeInteger(config.maxArtifactBytes) || config.maxArtifactBytes <= 0 || config.maxArtifactBytes > 2 * 1024 ** 3)
    return fail('publisher-boundary-invalid');
  const { installedVersion, lastAcceptedVersion, signal, now, isCurrent } = context;
  const current = () => !signal.aborted && isCurrent() === true;
  const requireCurrent = () => { if (!current()) throw Error('update-context-stale'); };
  const cleanups: (() => void)[] = [];
  const open = async (url: string, max: number) => {
    requireCurrent();
    const r = await transport(url, max, signal);
    if (r.close) cleanups.push(r.close);
    requireCurrent();
    if (r.status !== 200 || r.url !== url || r.redirected !== false) throw Error('response-identity-invalid');
    return r.body;
  };
  try {
    let count = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of await open(config.metadataUrl, MAX_ENVELOPE_BYTES)) {
      requireCurrent();
      if (!(chunk instanceof Uint8Array) || (count += chunk.byteLength) > MAX_ENVELOPE_BYTES) return fail('envelope-size-invalid');
      chunks.push(Buffer.from(chunk));
    }
    requireCurrent();
    const authenticated = authenticateWindowsUpdateMetadata(Buffer.concat(chunks), config, { installedVersion, lastAcceptedVersion, now });
    if (!authenticated.ok) return authenticated;
    const d = authenticated.descriptor;
    const clock = authenticated.checkedAt;
    const digest = createHash('sha256');
    count = 0;
    for await (const chunk of await open(d.artifactUrl, d.artifactBytes)) {
      requireCurrent();
      if (!(chunk instanceof Uint8Array) || (count += chunk.byteLength) > d.artifactBytes) return fail('artifact-size-mismatch');
      digest.update(chunk);
    }
    requireCurrent();
    const completedAt = now();
    if (!Number.isSafeInteger(completedAt) || completedAt < clock || completedAt >= d.expiresAt) return fail('metadata-expired-during-download');
    if (count !== d.artifactBytes) return fail('artifact-size-mismatch');
    if (digest.digest('hex') !== d.sha256) return fail('artifact-digest-mismatch');
    return { ok: true, state: 'authenticated-artifact', installable: false, version: d.version, sha256: d.sha256,
      artifactBytes: count, issuer: config.issuer, keyId: config.keyId, metadataSha256: authenticated.metadataSha256 };
  } catch (e) {
    // Do not leak transport URLs, proxy data or exception details to the UI.
    return fail(!current() ? 'update-context-stale' : e instanceof Error && e.message === 'response-identity-invalid' ? e.message : 'update-transport-failed');
  } finally {
    for (const close of cleanups) close();
  }
}

export type AuthenticatedUpdateMetadata = { readonly ok: true; readonly descriptor: Readonly<WindowsUpdateDescriptor>;
  readonly issuer: string; readonly keyId: string; readonly metadataSha256: string; readonly checkedAt: number;
  /** Exact signed envelope retained for independent native after-exit validation. */
  readonly signedEnvelope?: string };
/** Passive authentication of exact envelope bytes. No network, file, installer or restart effects.
 * Shared by the original artifact workflow and GitHub discovery; signatures are verified only by
 * the existing Ed25519 verifier. A receipt alone is never installed-runtime entitlement. */
export function authenticateWindowsUpdateMetadata(bytes: Uint8Array, provisioned: Readonly<PublisherUpdateConfig> | null,
  context: Pick<UpdateContext, 'installedVersion' | 'lastAcceptedVersion' | 'now'> & {
    /** MAIN durable accepted-for-preparation receipt, never a feed/renderer value.
     * Allows exact revalidation after deferral/failure, not a new authorization. */
    readonly acceptedMetadataSha256?: string;
  },
): AuthenticatedUpdateMetadata | { readonly ok: false; readonly reason: string } {
  const fail = (reason: string) => ({ ok: false as const, reason });
  if (!provisioned?.publicKeyPem) return fail('trust-anchor-unconfigured');
  const config = { ...provisioned }; // caller mutation during await cannot widen trust
  const anchor = parseUpdateTrustAnchor(config.publicKeyPem);
  if (!anchor || anchor.export({ type: 'spki', format: 'pem' }).toString().trim() !== config.publicKeyPem.trim()) return fail('trust-anchor-invalid');
  if (!config.metadataUrl || !config.artifactDirectoryUrl) return fail('feed-unconfigured');
  if (!https(config.metadataUrl) || !https(config.artifactDirectoryUrl)?.pathname.endsWith('/') ||
      !/^[a-z0-9][a-z0-9.-]{0,127}$/.test(config.issuer) || !/^[A-Za-z0-9_-]{1,64}$/.test(config.keyId) ||
      !Number.isSafeInteger(config.maxArtifactBytes) || config.maxArtifactBytes <= 0 || config.maxArtifactBytes > 2 * 1024 ** 3)
    return fail('publisher-boundary-invalid');

  const { installedVersion, lastAcceptedVersion, now } = context;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_ENVELOPE_BYTES) return fail('envelope-size-invalid');
    const envelope = canonicalJson(bytes);
    if (!envelope || !exactKeys(envelope, ['metadata', 'signature'])) return fail('envelope-invalid');
    const raw = base64(envelope.metadata, MAX_METADATA_BYTES);
    const signature = base64(envelope.signature, 64);
    if (!raw || signature?.length !== 64) return fail('signed-envelope-invalid');
    const auth = inspectWindowsUpdateSignature(raw, envelope.signature, anchor);
    if (!auth.ok) return auth;
    const metadata = canonicalJson(raw);
    if (!metadata || !exactKeys(metadata, fields) || metadata.schema !== 1) return fail('metadata-schema-invalid');
    if (metadata.issuer !== config.issuer || metadata.keyId !== config.keyId) return fail('publisher-identity-mismatch');
    const clock = now();
    if (!Number.isSafeInteger(clock) || clock < 0 || !Number.isSafeInteger(metadata.issuedAt) ||
        !Number.isSafeInteger(metadata.expiresAt) || (metadata.issuedAt as number) > clock ||
        (metadata.issuedAt as number) < 0 || (metadata.expiresAt as number) <= (metadata.issuedAt as number) ||
        (metadata.expiresAt as number) - (metadata.issuedAt as number) > MAX_VALIDITY_MS) return fail('metadata-time-invalid');
    const policy = inspectWindowsUpdateDescriptor(metadata, config.metadataUrl, config, installedVersion, clock, lastAcceptedVersion);
    if (!policy.ok) return policy;
    const metadataSha256 = createHash('sha256').update(raw).digest('hex');
    if (metadata.version === lastAcceptedVersion && metadataSha256 !== context.acceptedMetadataSha256) return fail('version-replayed');


  return { ok: true, descriptor: Object.freeze({ ...metadata }) as unknown as WindowsUpdateDescriptor,
    issuer: config.issuer, keyId: config.keyId, metadataSha256, checkedAt: clock,
    signedEnvelope: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
}
