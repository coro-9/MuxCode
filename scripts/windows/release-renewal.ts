// Publisher-side only. The grant comes from the owner-controlled signer configuration.
// The publisher must read the active grant and release/policy head again after signing.
import { createHash } from 'node:crypto';
import { createPinnedManifestSigner, verifyManifestEnvelope } from './release-signer.mjs';
import type { GitHubUpdateSource } from '../../apps/desktop/src/main/github-update-discovery.js';
import { authorizeUpdateKey, verifyUpdateKeyPolicy } from '../../apps/desktop/src/main/update-key-policy.js';

export interface ReleaseRenewalGrant {
  readonly originalEnvelopeSha256: string;
  readonly policyRevision: number;
  readonly policySha256: string; // digest of the signed policy body
}
export interface ReleaseRenewalHead {
  readonly tag: string;
  readonly originalEnvelope: Uint8Array;
  readonly currentEnvelope: Uint8Array;
  readonly currentPolicy: string;
}
const day = 24 * 60 * 60 * 1000;
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
function requireCondition(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

/** Reissue only the already approved package. Never extend a revoked statement
 * into a new digest, cross a policy epoch, or future-date a statement. The
 * original envelope remains the authorization anchor across successive runs. */
export function prepareReleaseRenewal(source: GitHubUpdateSource, rootPem: string,
  grant: ReleaseRenewalGrant, head: ReleaseRenewalHead, now: number): Buffer {
  requireCondition(sha(head.originalEnvelope) === grant.originalEnvelopeSha256, 'renewal-original-pin');
  const key = source.publisher.publicKeyPem;
  const original = verifyManifestEnvelope(head.originalEnvelope, key);
  const current = verifyManifestEnvelope(head.currentEnvelope, key);
  const url = `https://github.com/${source.owner}/${source.repository}/releases/download/${head.tag}/muse_code_desktop_windows-${original.version}-full.nupkg`;
  requireCondition(head.tag === 'v' + original.version && original.artifactUrl === url &&
    original.artifactBytes <= source.publisher.maxArtifactBytes &&
    original.issuer === source.publisher.issuer && original.keyId === source.publisher.keyId, 'renewal-target');
  for (const field of Object.keys(original)) {
    if (field !== 'issuedAt' && field !== 'expiresAt') {
      requireCondition(current[field] === original[field], 'renewal-release-changed');
    }
  }
  const time = { earliest: now, latest: now };
  const policy = verifyUpdateKeyPolicy(head.currentPolicy, {
    rootPublicKeyPem: rootPem, issuer: source.publisher.issuer,
    revision: grant.policyRevision, sha256: grant.policySha256,
  }, time);
  const activeKey = policy.keys.find(entry => entry.keyId === original.keyId);
  requireCondition(activeKey && current.issuedAt >= original.issuedAt && current.issuedAt < now, 'renewal-clock');
  const expiresAt = Math.min(now + day, policy.expiresAt, activeKey.notAfter);
  requireCondition(expiresAt > current.expiresAt, 'renewal-no-extension');
  const raw = Buffer.from(JSON.stringify({ ...original, issuedAt: now, expiresAt }));
  for (const bytes of [
    Buffer.from(JSON.parse(Buffer.from(head.originalEnvelope).toString('utf8')).metadata, 'base64'),
    Buffer.from(JSON.parse(Buffer.from(head.currentEnvelope).toString('utf8')).metadata, 'base64'),
  ]) {
    requireCondition(!policy.revokedMetadata.includes(sha(bytes)), 'renewal-metadata-revoked');
  }
  authorizeUpdateKey(policy, { issuer: original.issuer, keyId: original.keyId, publicKeyPem: key,
    version: original.version, metadataSha256: sha(raw), expiresAt }, time);
  return raw;
}

/** The capability belongs to the owner. It receives exact public statement
 * bytes and returns a signature. It must enforce its own approved scope. */
export async function renewReleaseMetadata(source: GitHubUpdateSource, rootPem: string,
  readActive: () => { grant: ReleaseRenewalGrant; head: ReleaseRenewalHead } |
    Promise<{ grant: ReleaseRenewalGrant; head: ReleaseRenewalHead }>,
  capability: { keyId: string; publicKeyPem: string; sign(data: Uint8Array): Promise<Uint8Array> },
  clock: () => number = Date.now) {
  source = structuredClone(source);
  const initial = structuredClone(await readActive());
  const issuedAt = clock();
  const raw = prepareReleaseRenewal(source, rootPem, initial.grant, initial.head, issuedAt);
  const expiresAt = JSON.parse(raw.toString('utf8')).expiresAt;
  const { issuer, keyId, publicKeyPem } = source.publisher;
  const signer = createPinnedManifestSigner({ issuer, keyId, publicKeyPem }, capability);
  const currentTime = () => {
    const now = clock();
    return Number.isSafeInteger(now) && now >= issuedAt && now < expiresAt;
  };
  const envelope = await signer.sign(raw, currentTime);
  const { grant, head } = await readActive();
  requireCondition(grant.policySha256 === initial.grant.policySha256 && grant.policyRevision === initial.grant.policyRevision &&
    grant.originalEnvelopeSha256 === initial.grant.originalEnvelopeSha256 &&
    sha(head.currentEnvelope) === sha(initial.head.currentEnvelope) &&
    prepareReleaseRenewal(source, rootPem, grant, head, issuedAt).equals(raw) && currentTime(), 'renewal-authorization-changed');
  return Buffer.from(JSON.stringify(envelope));
}
