import { createHash } from 'node:crypto';
import { exactUpdateObject, updateCounter, updateDigest, validUpdateTime } from './update-key-policy.js';
import { validUpdateWitness, type UpdateWitnessState } from './update-trust-client.js';

/** Data contract only. The future installer-owned authority must establish the
 * channel, immutable installation and actual parent exit itself. No caller
 * boolean, profile file or this shape validator establishes native authority. */
export interface UpdateApplyAfterExitRequest {
  readonly schema: 1;
  readonly challenge: string;
  readonly installationId: string;
  readonly binding: string;
  readonly parent: { readonly pid: number; readonly creationTicks: string; readonly executableSha256: string };
  readonly release: {
    readonly version: string; readonly metadataSha256: string; readonly packageSha256: string;
    readonly mainSha256: string; readonly updaterSha256: string; readonly updaterCertificateSha256: string;
    readonly publisherSignature: 'authenticode' | 'ed25519-manifest';
  };
  readonly policy: { readonly revision: number; readonly sha256: string };
  readonly witness: UpdateWitnessState;
  readonly timeFloor: { readonly earliest: number; readonly sequence: number };
  readonly expiresAt: number;
}
/** The authority must authenticate callers/endpoints, wait for this exact parent
 * to exit, refresh protected time/policy/witness, verify the signed statement
 * and current revocation, then atomically consume the one-use request. A reply
 * cannot itself execute or authorize an installer in the JavaScript process. */
export interface UpdateApplyAfterExitPort {
  inspectAfterParentExit(request: Readonly<UpdateApplyAfterExitRequest>): unknown;
}
const refuse = (): never => { throw Error('update-apply-contract-rejected'); };
function snapshot<T>(value:T):T { try { return structuredClone(value); } catch { return refuse(); } }
function validateRequest(r: UpdateApplyAfterExitRequest): void {
  if (!exactUpdateObject(r,['schema','challenge','installationId','binding','parent','release','policy','witness','timeFloor','expiresAt']) || r.schema !== 1 ||
      typeof r.challenge !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(r.challenge) ||
      typeof r.installationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(r.installationId) || !updateDigest(r.binding) ||
      !exactUpdateObject(r.parent,['pid','creationTicks','executableSha256']) || !updateCounter(r.parent.pid) || r.parent.pid < 1 ||
      typeof r.parent.creationTicks !== 'string' || !/^[1-9][0-9]{0,19}$/.test(r.parent.creationTicks) || !updateDigest(r.parent.executableSha256) ||
      !exactUpdateObject(r.release,['version','metadataSha256','packageSha256','mainSha256','updaterSha256','updaterCertificateSha256','publisherSignature']) ||
      typeof r.release.version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(r.release.version) ||
      !r.release.version.split('.').every(v=>Number.isSafeInteger(Number(v))) ||
      !['metadataSha256','packageSha256','mainSha256','updaterSha256','updaterCertificateSha256'].every(k=>updateDigest((r.release as any)[k])) ||
      !['authenticode','ed25519-manifest'].includes(r.release.publisherSignature) ||
      (r.release.publisherSignature === 'authenticode') === (r.release.updaterCertificateSha256 === '0'.repeat(64)) ||
      !exactUpdateObject(r.policy,['revision','sha256']) || !updateCounter(r.policy.revision) || !updateDigest(r.policy.sha256) ||
      !validUpdateWitness(r.witness,false) || !exactUpdateObject(r.timeFloor,['earliest','sequence']) || !updateCounter(r.timeFloor.earliest) || !updateCounter(r.timeFloor.sequence) || !updateCounter(r.expiresAt) || r.expiresAt <= r.timeFloor.earliest) return refuse();
}
/** Fixed field order avoids caller insertion order becoming request identity.
 * The digest binds PUBLIC hashes/identity only and is not a signature/permit. */
export function updateApplyRequestSha256(request: UpdateApplyAfterExitRequest): string {
  const r=snapshot(request);
  validateRequest(r);
  return createHash('sha256').update(JSON.stringify({schema:1,challenge:r.challenge,installationId:r.installationId,binding:r.binding,
    parent:{pid:r.parent.pid,creationTicks:r.parent.creationTicks,executableSha256:r.parent.executableSha256},
    release:{version:r.release.version,metadataSha256:r.release.metadataSha256,packageSha256:r.release.packageSha256,mainSha256:r.release.mainSha256,updaterSha256:r.release.updaterSha256,updaterCertificateSha256:r.release.updaterCertificateSha256,publisherSignature:r.release.publisherSignature},
    policy:{revision:r.policy.revision,sha256:r.policy.sha256},witness:{revision:r.witness.revision,sha256:r.witness.sha256},timeFloor:{earliest:r.timeFloor.earliest,sequence:r.timeFloor.sequence},expiresAt:r.expiresAt})).digest('hex');
}
/** Pure offline interface conformance: deliberately NEVER an installation permit.
 * A real native authority must independently establish every statement here;
 * replay/one-use consumption, authenticated time and parent exit need Campaign 2. */
export function inspectUpdateApplyEvidence(input: UpdateApplyAfterExitRequest, reply: unknown) {
  const request=snapshot(input), evidence=snapshot(reply);
  const digest=updateApplyRequestSha256(request);
  if (!exactUpdateObject(evidence,['schema','challenge','installationId','binding','requestSha256','parent','time','policy','witness','decision']) ||
      evidence.schema !== 1 || evidence.challenge !== request.challenge || evidence.installationId !== request.installationId || evidence.binding !== request.binding || evidence.requestSha256 !== digest ||
      !exactUpdateObject(evidence.parent,['pid','creationTicks','executableSha256','state']) || evidence.parent.pid !== request.parent.pid || evidence.parent.creationTicks !== request.parent.creationTicks || evidence.parent.executableSha256 !== request.parent.executableSha256 || evidence.parent.state !== 'exited' ||
      !exactUpdateObject(evidence.time,['earliest','latest','sequence']) || !validUpdateTime(evidence.time as any) || !updateCounter(evidence.time.sequence) || evidence.time.latest - evidence.time.earliest > 60000 || evidence.time.latest >= request.expiresAt || evidence.time.earliest < request.timeFloor.earliest || evidence.time.sequence < request.timeFloor.sequence ||
      !exactUpdateObject(evidence.policy,['revision','sha256']) || evidence.policy.revision !== request.policy.revision || evidence.policy.sha256 !== request.policy.sha256 ||
      !validUpdateWitness(evidence.witness,false) || evidence.witness.revision !== request.witness.revision || evidence.witness.sha256 !== request.witness.sha256 || evidence.decision !== 'authorized') return refuse();
  // Equality is intentionally strict: policy/witness drift requires a fresh
  // native request; an old pending operation cannot borrow newer authority.
  return Object.freeze({state:'offline-contract-consistent' as const,requestSha256:digest,nativeQualified:false as const,installable:false as const});
}