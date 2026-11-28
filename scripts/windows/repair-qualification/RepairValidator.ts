/** New repair-only validator. Native SYSTEM owns all observations and inputs.
 * This never issues a launch permit and never accepts a caller clock as trusted. */
import { createHash } from 'node:crypto';
import { readSync, writeSync } from 'node:fs';
import { exactUpdateObject, verifyUpdateKeyPolicy, authorizeUpdateKey, validUpdateTime, updateCounter, updateDigest } from '../../../apps/desktop/src/main/update-key-policy.js';
import { authenticateWindowsUpdateMetadata } from '../../../apps/desktop/src/main/windows-update-workflow.js';
import { stableUpdateVersion, compareUpdateVersions } from '../../../apps/desktop/src/main/github-update-discovery.js';
const reject = (): never => { throw Error('repair-target-refused'); };
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function validateRepairTarget(input: any) {
  if (!exactUpdateObject(input, ['purpose','installation','observation','signedEnvelope','target','original'])) return reject();
  const { installation: c, observation: o, target: t, original } = input;
  if (!['prepare-component','repair'].includes(input.purpose) || !exactUpdateObject(c,['installationId','binding','policyRootPublicKeyPem','publisher','installedVersion','installedMainSha256','updaterSha256','updaterCertificateSha256','publisherSignature']) ||
      !exactUpdateObject(o,['time','policy','witness','ledgerJson']) || !exactUpdateObject(o.time,['earliest','latest','sequence']) || !validUpdateTime(o.time) || !updateCounter(o.time.sequence) || o.time.latest-o.time.earliest>60000 ||
      !exactUpdateObject(o.policy,['revision','sha256','envelope']) || !exactUpdateObject(o.witness,['revision','sha256']) || !updateCounter(o.witness.revision) || !updateDigest(o.witness.sha256) ||
      !exactUpdateObject(t,['version','mainSha256','asarSha256','packageSha256','packageBytes','metadataSha256']) || !stableUpdateVersion(t.version) || ![t.mainSha256,t.asarSha256,t.packageSha256,t.metadataSha256,c.binding,c.installedMainSha256,c.updaterSha256].every(updateDigest) || !updateCounter(t.packageBytes) || t.packageBytes===0 || t.packageBytes>1073741824 ||
      !stableUpdateVersion(c.installedVersion) || c.publisherSignature!=='ed25519-manifest' || c.updaterCertificateSha256!=='0'.repeat(64) || typeof input.signedEnvelope!=='string' || Buffer.byteLength(input.signedEnvelope)>16384 || typeof o.ledgerJson!=='string' || Buffer.byteLength(o.ledgerJson)>2048) return reject();
  const r=JSON.parse(o.ledgerJson);
  if (JSON.stringify(r)!==o.ledgerJson || !exactUpdateObject(r,['revision','binding','version','metadataSha256','clock']) || !updateCounter(r.revision) || !updateCounter(r.clock) || r.clock>o.time.earliest || r.binding!==c.binding || !stableUpdateVersion(r.version) || !updateDigest(r.metadataSha256) || r.revision!==o.witness.revision || hash(o.ledgerJson)!==o.witness.sha256) return reject();
  if (input.purpose==='repair') {
    if (!exactUpdateObject(original,['stage','version','mainSha256','asarSha256','packageSha256','metadataSha256','baselineVersion','baselineMainSha256','installerExit']) || !['consumed','running'].includes(original.stage) || original.installerExit!==null ||
        original.version!==t.version || original.mainSha256!==t.mainSha256 || original.asarSha256!==t.asarSha256 || original.packageSha256!==t.packageSha256 || original.metadataSha256!==t.metadataSha256 || original.baselineVersion!==c.installedVersion || original.baselineMainSha256!==c.installedMainSha256 ||
        r.version!==t.version || r.metadataSha256!==t.metadataSha256) return reject();
  } else if (original!==null || !(r.version===c.installedVersion&&r.metadataSha256==='0'.repeat(64) || r.version===t.version&&r.metadataSha256===t.metadataSha256)) return reject();
  const policy=verifyUpdateKeyPolicy(o.policy.envelope,{rootPublicKeyPem:c.policyRootPublicKeyPem,issuer:c.publisher.issuer,revision:o.policy.revision,sha256:o.policy.sha256},o.time);
  const directory=c.publisher.artifactDirectoryUrl;
  if (typeof directory!=='string' || !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/releases\/download\/v\d+\.\d+\.\d+\/$/.test(directory) || c.publisher.metadataUrl!==directory+'muxcode-update.json') return reject();
  const releaseDirectory=directory.replace(/v\d+\.\d+\.\d+\/$/,'v'+t.version+'/');
  const metadata=authenticateWindowsUpdateMetadata(Buffer.from(input.signedEnvelope),{...c.publisher,metadataUrl:releaseDirectory+'muxcode-update.json',artifactDirectoryUrl:releaseDirectory},{installedVersion:c.installedVersion,lastAcceptedVersion:r.version,acceptedMetadataSha256:r.metadataSha256,now:()=>o.time.earliest});
  if (!metadata.ok || compareUpdateVersions(t.version,c.installedVersion)<=0) return reject();
  const d=metadata.descriptor;
  if (d.version!==t.version || d.mainSha256!==t.mainSha256 || d.sha256!==t.packageSha256 || d.artifactBytes!==t.packageBytes || metadata.metadataSha256!==t.metadataSha256 || d.expiresAt<=o.time.latest) return reject();
  authorizeUpdateKey(policy,{issuer:metadata.issuer,keyId:metadata.keyId,publicKeyPem:c.publisher.publicKeyPem,version:d.version,metadataSha256:metadata.metadataSha256,expiresAt:d.expiresAt},o.time);
  const key=policy.keys.find(k=>k.keyId===metadata.keyId);if(!key)return reject();
  return {schema:1,version:t.version,packageSha256:t.packageSha256,packageBytes:t.packageBytes,mainSha256:t.mainSha256,metadataSha256:t.metadataSha256,authorityExpiresAt:Math.min(d.expiresAt,policy.expiresAt,key.notAfter)};
}
async function main(){try{const b=Buffer.alloc(65537);let n=0;for(;;){const k=readSync(0,b,n,b.length-n,null);if(!k)break;n+=k;if(n>65536)reject();}if(!n)reject();const s=new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,n)),v=JSON.parse(s);if(JSON.stringify(v)!==s)reject();writeSync(1,JSON.stringify(validateRepairTarget(v)));}catch{writeSync(2,'repair-target-refused');process.exitCode=1;}}
if(process.argv[1]?.endsWith('repair-validator.cjs'))void main();
