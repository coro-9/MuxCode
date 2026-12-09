import { createHash } from 'node:crypto';
import { authorizeUpdateKey, exactUpdateObject, updateCounter, updateDigest, validUpdateTime, verifyUpdateKeyPolicy } from './update-key-policy.js';
import { authenticateWindowsUpdateMetadata, type PublisherUpdateConfig } from './windows-update-workflow.js';
import { updateApplyRequestSha256, type UpdateApplyAfterExitRequest } from './update-apply-contract.js';
import { compareUpdateVersions, stableUpdateVersion } from './github-update-discovery.js';
import type { UpdateSecurityRecord } from './update-security-ledger.js';

/** Executed by the installer-owned authority, from a pinned protected bundle.
 * This module is deliberately not a factory for QualifiedNativeUpdateTrust.
 * Native code supplies authenticated time, protected records and held handles;
 * caller JSON cannot attest any of those facts. No private signing key is used. */
export interface AuthorityInstallation {
  readonly installationId: string;
  readonly binding: string;
  readonly policyRootPublicKeyPem: string;
  readonly publisher: Readonly<PublisherUpdateConfig>;
  readonly installedVersion: string;
  readonly installedMainSha256: string;
  readonly updaterSha256: string;
  readonly updaterCertificateSha256: string;
  readonly publisherSignature: 'authenticode' | 'ed25519-manifest';
}
export interface AuthorityObservation {
  readonly time: { readonly earliest: number; readonly latest: number; readonly sequence: number };
  readonly policy: { readonly revision: number; readonly sha256: string; readonly envelope: string };
  readonly witness: { readonly revision: number; readonly sha256: string };
  readonly ledgerJson: string;
}
export interface AuthorityApplyInput {
  readonly request: UpdateApplyAfterExitRequest;
  readonly signedEnvelope: string;
}
const reject = (): never => { throw Error('update-authority-release-rejected'); };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
/** Policy validation for native read/CAS. The host, not this pure function,
 * authenticates the installation and advances the protected floors. */
export function validateAuthorityObservation(installation: AuthorityInstallation, observation: Omit<AuthorityObservation, 'ledgerJson'>) {
  const c = structuredClone(installation), o = structuredClone(observation);
  if (!exactUpdateObject(o, ['time','policy','witness']) || !exactUpdateObject(o.time, ['earliest','latest','sequence']) ||
      !validUpdateTime(o.time) || !updateCounter(o.time.sequence) || o.time.latest - o.time.earliest > 60000 ||
      !exactUpdateObject(o.policy, ['revision','sha256','envelope']) || !exactUpdateObject(o.witness, ['revision','sha256']) ||
      !(o.witness.revision === -1 && o.witness.sha256 === 'absent' || updateCounter(o.witness.revision) && updateDigest(o.witness.sha256))) return reject();
  verifyUpdateKeyPolicy(o.policy.envelope, { rootPublicKeyPem: c.policyRootPublicKeyPem,
    issuer: c.publisher.issuer, revision: o.policy.revision, sha256: o.policy.sha256 }, o.time);
  return Object.freeze(o);
}
export function readAuthorityLedger(observed: AuthorityObservation, expectedBinding: string): Readonly<UpdateSecurityRecord> {
  if (typeof observed.ledgerJson !== 'string' || Buffer.byteLength(observed.ledgerJson) > 2048) return reject();
  const r = JSON.parse(observed.ledgerJson);
  if (JSON.stringify(r) !== observed.ledgerJson || !exactUpdateObject(r, ['revision','binding','version','metadataSha256','clock']) ||
      !updateCounter(r.revision) || !updateCounter(r.clock) || !stableUpdateVersion(r.version) ||
      r.binding !== expectedBinding || !updateDigest(r.metadataSha256) ||
      r.revision !== observed.witness.revision || hash(observed.ledgerJson) !== observed.witness.sha256) return reject();
  return Object.freeze(r) as Readonly<UpdateSecurityRecord>;
}
/** Re-authenticates the signed release under CURRENT protected policy/time and
 * the exact accepted ledger. A returned decision is a prerequisite, not a
 * reusable permit: native code must still hold bytes, observe actual exit and
 * durably consume its digest immediately before sending to the pinned helper. */
export function validateAuthorityApply(installation: AuthorityInstallation, observation: AuthorityObservation, input: AuthorityApplyInput) {
  try {
    const c = structuredClone(installation), o = structuredClone(observation), v = structuredClone(input), r = v.request;
    if (!exactUpdateObject(c, ['installationId','binding','policyRootPublicKeyPem','publisher','installedVersion','installedMainSha256','updaterSha256','updaterCertificateSha256','publisherSignature']) ||
        !exactUpdateObject(o, ['time','policy','witness','ledgerJson']) || !exactUpdateObject(v, ['request','signedEnvelope']) ||
        !exactUpdateObject(o.time, ['earliest','latest','sequence']) || !validUpdateTime(o.time) ||
        !updateCounter(o.time.sequence) || o.time.latest - o.time.earliest > 60000 ||
        !exactUpdateObject(o.policy, ['revision','sha256','envelope']) ||
        !exactUpdateObject(o.witness, ['revision','sha256']) || !updateCounter(o.witness.revision) || !updateDigest(o.witness.sha256) ||
        !stableUpdateVersion(c.installedVersion) || !updateDigest(c.installedMainSha256) ||
        typeof v.signedEnvelope !== 'string' || Buffer.byteLength(v.signedEnvelope) > 16384) return reject();
    const requestSha256 = updateApplyRequestSha256(r);
    if (r.installationId !== c.installationId || r.binding !== c.binding || r.parent.executableSha256 !== c.installedMainSha256 ||
        r.release.updaterSha256 !== c.updaterSha256 || r.release.updaterCertificateSha256 !== c.updaterCertificateSha256 ||
        r.release.publisherSignature !== c.publisherSignature ||
        r.policy.revision !== o.policy.revision || r.policy.sha256 !== o.policy.sha256 ||
        r.witness.revision !== o.witness.revision || r.witness.sha256 !== o.witness.sha256 ||
        o.time.earliest < r.timeFloor.earliest || o.time.sequence < r.timeFloor.sequence || o.time.latest >= r.expiresAt) return reject();
    const policy = verifyUpdateKeyPolicy(o.policy.envelope, { rootPublicKeyPem: c.policyRootPublicKeyPem,
      issuer: c.publisher.issuer, revision: o.policy.revision, sha256: o.policy.sha256 }, o.time);
    const accepted = readAuthorityLedger(o, c.binding);
    // Preparation durably advances this exact accepted statement. No different
    // release, old statement, or mismatched profile copy can borrow its witness.
    if (accepted.version !== r.release.version || accepted.metadataSha256 !== r.release.metadataSha256 ||
        accepted.clock > o.time.earliest || compareUpdateVersions(accepted.version, c.installedVersion) <= 0) return reject();
    // Keep the installed repository/key boundary while deriving this stable
    // release's URLs. Provisioning is not repeated for every new version.
    const directory = c.publisher.artifactDirectoryUrl;
    if (!/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/releases\/download\/v\d+\.\d+\.\d+\/$/.test(directory) ||
        c.publisher.metadataUrl !== directory + 'muxcode-update.json') return reject();
    const releaseDirectory = directory.replace(/v\d+\.\d+\.\d+\/$/, 'v' + r.release.version + '/');
    const publisher = { ...c.publisher, artifactDirectoryUrl: releaseDirectory, metadataUrl: releaseDirectory + 'muxcode-update.json' };
    const metadata = authenticateWindowsUpdateMetadata(Buffer.from(v.signedEnvelope), publisher, {
      installedVersion: c.installedVersion, lastAcceptedVersion: accepted.version,
      acceptedMetadataSha256: accepted.metadataSha256, now: () => o.time.earliest,
    });
    if (!metadata.ok) return reject();
    const d = metadata.descriptor;
    if (metadata.metadataSha256 !== r.release.metadataSha256 || d.version !== r.release.version ||
        d.sha256 !== r.release.packageSha256 || d.mainSha256 !== r.release.mainSha256 || d.expiresAt !== r.expiresAt ||
        d.expiresAt <= o.time.latest) return reject();
    authorizeUpdateKey(policy, { issuer: metadata.issuer, keyId: metadata.keyId, publicKeyPem: c.publisher.publicKeyPem,
      version: d.version, metadataSha256: metadata.metadataSha256, expiresAt: d.expiresAt }, o.time);
    const key = policy.keys.find(k => k.keyId === metadata.keyId)!;
    const authorityExpiresAt = Math.min(d.expiresAt, policy.expiresAt, key.notAfter);
    return Object.freeze({ schema: 1 as const, requestSha256, packageSha256: d.sha256, packageBytes: d.artifactBytes,
      mainSha256: d.mainSha256, version: d.version, witnessRevision: o.witness.revision,
      witnessSha256: o.witness.sha256, policyRevision: o.policy.revision, policySha256: o.policy.sha256, authorityExpiresAt,
      expiresAt: d.expiresAt, requiresNativeConsumption: true as const });
  } catch { return reject(); }
}
