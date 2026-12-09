import { createHash } from 'node:crypto';
import { compareUpdateVersions } from '../../apps/desktop/src/main/github-update-discovery.js';
import { readAuthorityLedger, type AuthorityInstallation, type AuthorityObservation } from '../../apps/desktop/src/main/update-authority-engine.js';
import { authenticateUpdateKeyPolicy, authorizeUpdateKey, exactUpdateObject, updateCounter, updateDigest, validUpdateTime, verifyUpdateKeyPolicy } from '../../apps/desktop/src/main/update-key-policy.js';
import { authenticateWindowsUpdateMetadata } from '../../apps/desktop/src/main/windows-update-workflow.js';
import { inspectWindowsUpdateSignature, parseUpdateTrustAnchor } from '../../apps/desktop/src/main/windows-update-signature.js';

// Native Setup measures these from retained handles. This read-only verifier
// has no service, process, ledger-writing, or installer-launch entry point.
interface MeasuredFile {
  readonly bytes: number;
  readonly sha256: string;
}
export interface ManualUpgradeMedia {
  readonly installer: MeasuredFile;
  readonly package: MeasuredFile;
  readonly installedMainSha256: string;
  readonly installedAsarSha256: string;
  readonly updaterSha256: string;
}
const predecessors: ReadonlyMap<string, readonly string[]> = new Map([
  ['1.0.2', ['7a30d242d0120cd67c0ef7b2955a4f4456e853b08ab78eca2a17c3c315857077', 'b99a2b9d80c7726cb32283902f2ee2744efc4ebb22783db8e9131ee33b9c50f1']],
  ['1.0.3', ['1e662391208c14a7f08e34f236e16947cd69df64c7d38ef07cd1a63ca762d762', 'b8b276aaf78dff35b18db0482893bbf4d3b6c9a4d0ced63b454601c569fb46c8']],
  ['1.0.4', ['e9f2785e42b3551e2332f1457ce877d9aeab27d1ab28dc1780fdc3f3487276b1', '970cf7cb4feeff58f4005a4d0beef19f4bac65935378fe8f53fd13bb5d621276']],
]);
const releaseBase = 'https://github.com/coro-9/MuxCode/releases/download/v';
const version = '1.0.5';
const fail = (): never => { throw Error('manual-upgrade-media-rejected'); };

// The native enrollment reader supplies null only after checking both the
// original untouched enrollment witness and physical absence of ledger.json.
// A missing record for an established witness is always a failed repair.
export type InstallerObservation = Omit<AuthorityObservation,'ledgerJson'> & { readonly ledgerJson: string | null };
type PolicyInput = AuthorityObservation['policy'];

// The protected ledger already authenticates the SHA-256 of the entire
// accepted metadata body. A successor may only change its two time fields.
// No historical date or digest supplied by a caller is a grant of authority.
function renewedWitness(current: string, initial: string | undefined,
  accepted: {metadataSha256:string;clock:number}, revoked: readonly string[]) {
  const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
  const raw=Buffer.from(JSON.parse(current).metadata,'base64'),body=JSON.parse(raw.toString('utf8'));
  const fresh=digest(raw);
  if(revoked.includes(accepted.metadataSha256))return fail();
  if(fresh===accepted.metadataSha256)return fresh;
  const day=86400000,step=day/2;
  function matches(issuedAt:number,expiresAt:number){
    return [issuedAt,expiresAt].every(Number.isSafeInteger) && issuedAt>=0 && issuedAt<=accepted.clock &&
      accepted.clock<expiresAt && expiresAt-issuedAt<=day && issuedAt<body.issuedAt && expiresAt<=body.expiresAt &&
      digest(Buffer.from(JSON.stringify({...body,issuedAt,expiresAt})))===accepted.metadataSha256;
  }
  const anchors=[body.issuedAt];
  if(initial!==undefined){
    if(typeof initial!=='string'||Buffer.byteLength(initial)>16384)return fail();
    const original=JSON.parse(Buffer.from(JSON.parse(initial).metadata,'base64').toString('utf8'));
    if(matches(original.issuedAt,original.expiresAt))return fresh;
    anchors.push(original.issuedAt);
  }
  for(const anchor of anchors){
    if(!Number.isSafeInteger(anchor))continue;
    const near=anchor+Math.floor((accepted.clock-anchor)/step)*step;
    for(const at of [near,near-step]){
      if(matches(at,at+day))return fresh;
    }
  }
  return fail();
}

export function selectInstallerPolicy(installation: AuthorityInstallation, observed: InstallerObservation,
  successors: readonly PolicyInput[]): PolicyInput {
  // The wire reader retains its 256 KiB ceiling. This count fits a complete
  // commissioned year and the published legacy enrollment floors.
  if (!Array.isArray(successors) || successors.length>128) return fail();
  const authenticate = (input: PolicyInput) => {
    if (!exactUpdateObject(input,['revision','sha256','envelope'])) return fail();
    return authenticateUpdateKeyPolicy(input.envelope,{rootPublicKeyPem:installation.policyRootPublicKeyPem,
      issuer:installation.publisher.issuer,revision:input.revision,sha256:input.sha256});
  };
  let selected=observed.policy, prior=authenticate(selected);
  for (const item of successors) {
    const next=authenticate(item);
    if (next.revision!==prior.revision+1 || next.issuedAt<prior.issuedAt || next.expiresAt<=prior.expiresAt ||
      !prior.revokedMetadata.every(hash=>next.revokedMetadata.includes(hash)) ||
      !prior.keys.every(key=>key.state!=='revoked' || next.keys.some(k=>k.keyId===key.keyId &&
        k.publicKeyPem===key.publicKeyPem && k.state==='revoked'))) return fail();
    prior=next;selected=item;
  }
  return selected;
}

export function inspectManualUpgradeMedia(installation: AuthorityInstallation, observation: InstallerObservation,
  media: ManualUpgradeMedia, releaseEnvelope: string, installerEnvelope: string, successors: readonly PolicyInput[] = [], initial?: string) {
  const { publisher, installedVersion } = installation;
  const predecessor = predecessors.get(installedVersion);
  if (!exactUpdateObject(installation, ['installationId','binding','policyRootPublicKeyPem','publisher','installedVersion',
        'installedMainSha256','updaterSha256','updaterCertificateSha256','publisherSignature']) ||
      !exactUpdateObject(publisher, ['issuer','keyId','publicKeyPem','metadataUrl','artifactDirectoryUrl','maxArtifactBytes']) ||
      !predecessor || !updateDigest(installation.binding) ||
      !/^muxcode-[0-9a-f]{32}$/.test(installation.installationId) ||
      installation.publisherSignature !== 'ed25519-manifest' || installation.updaterCertificateSha256 !== '0'.repeat(64) ||
      publisher.metadataUrl !== publisher.artifactDirectoryUrl + 'muxcode-update.json' ||
      ![...predecessors.keys()].some(v => compareUpdateVersions(v, installedVersion) <= 0 && publisher.artifactDirectoryUrl === releaseBase + v + '/') ||
      !Number.isSafeInteger(publisher.maxArtifactBytes) || publisher.maxArtifactBytes <= 0 ||
      !exactUpdateObject(media, ['installer','package','installedMainSha256','installedAsarSha256','updaterSha256']) ||
      media.installedMainSha256 !== predecessor[0] || installation.installedMainSha256 !== predecessor[0] ||
      media.installedAsarSha256 !== predecessor[1] || !updateDigest(media.updaterSha256) || media.updaterSha256 !== installation.updaterSha256) return fail();
  for (const file of [media.installer, media.package]) {
    if (!exactUpdateObject(file, ['bytes','sha256']) || !updateDigest(file.sha256) || !Number.isSafeInteger(file.bytes) ||
        file.bytes <= 0 || file.bytes > Math.min(publisher.maxArtifactBytes, 1073741824)) return fail();
  }
  const { time, policy, witness } = observation;
  if (!exactUpdateObject(observation, ['time','policy','witness','ledgerJson']) ||
      !exactUpdateObject(time, ['earliest','latest','sequence']) || !validUpdateTime(time) || !updateCounter(time.sequence) ||
      time.latest - time.earliest > 60000 || !exactUpdateObject(witness, ['revision','sha256']) ||
      !exactUpdateObject(policy, ['revision','sha256','envelope'])) return fail();
  const selected = successors.length ? selectInstallerPolicy(installation,observation,successors) : policy;
  const active = verifyUpdateKeyPolicy(selected.envelope, {rootPublicKeyPem: installation.policyRootPublicKeyPem,
    issuer: publisher.issuer, revision: selected.revision, sha256: selected.sha256}, time);
  let accepted;
  if (observation.ledgerJson===null) {
    if (witness.revision!==-1 || witness.sha256!=='absent') return fail();
    accepted={version:installedVersion,clock:0,metadataSha256:'0'.repeat(64)};
  } else {
    if (!updateCounter(witness.revision) || !updateDigest(witness.sha256)) return fail();
    accepted=readAuthorityLedger({...observation,ledgerJson:observation.ledgerJson},installation.binding);
  }
  if (accepted.clock > time.earliest || compareUpdateVersions(accepted.version, installedVersion) < 0 ||
      typeof releaseEnvelope !== 'string' || Buffer.byteLength(releaseEnvelope) > 16384 ||
      typeof installerEnvelope !== 'string' || Buffer.byteLength(installerEnvelope) > 8192) return fail();
  const directory = releaseBase + version + '/';
  const release = authenticateWindowsUpdateMetadata(Buffer.from(releaseEnvelope), {...publisher, artifactDirectoryUrl: directory,
    metadataUrl: directory + 'muxcode-update.json'}, {installedVersion, lastAcceptedVersion: accepted.version,
    acceptedMetadataSha256: accepted.version===version
      ? renewedWitness(releaseEnvelope,initial,accepted,active.revokedMetadata) : accepted.metadataSha256, now: () => time.earliest});
  if (!release.ok || release.descriptor.version !== version || release.descriptor.sha256 !== media.package.sha256 ||
      release.descriptor.artifactBytes !== media.package.bytes) return fail();
  authorizeUpdateKey(active, {issuer: release.issuer, keyId: release.keyId, publicKeyPem: publisher.publicKeyPem,
    version, metadataSha256: release.metadataSha256, expiresAt: release.descriptor.expiresAt}, time);
  // Reconstruct the publisher's exact statement from independently measured
  // media. No path, expected file digest or target is taken from the statement.
  const expected = Buffer.from(JSON.stringify({purpose: 'muxcode-windows-x64-installer-v1', repository: 'coro-9/MuxCode',
    issuer: release.issuer, keyId: release.keyId, version, packageSha256: media.package.sha256,
    filename: 'MuxCode-Desktop-Windows-Setup-x64.exe', bytes: media.installer.bytes, sha256: media.installer.sha256}));
  const envelope = JSON.parse(installerEnvelope);
  if (JSON.stringify(envelope) !== installerEnvelope || !exactUpdateObject(envelope, ['installer','signature']) ||
      envelope.installer !== expected.toString('base64') ||
      !inspectWindowsUpdateSignature(expected, envelope.signature, parseUpdateTrustAnchor(publisher.publicKeyPem)).ok) return fail();
  const key = active.keys.find(k => k.keyId === release.keyId)!;
  return Object.freeze({version, metadataSha256: release.metadataSha256, mainSha256: release.descriptor.mainSha256,
    packageSha256: media.package.sha256, installerStatementSha256: createHash('sha256').update(expected).digest('hex'),
    expiresAt: Math.min(release.descriptor.expiresAt, active.expiresAt, key.notAfter)});
}
