import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateApplyRequestSha256, inspectUpdateApplyEvidence, type UpdateApplyAfterExitRequest } from './update-apply-contract.js';
import { isQualifiedNativeUpdateTrust } from './update-trust-client.js';
function fixture(){
  const request:UpdateApplyAfterExitRequest={schema:1,challenge:'12345678-1234-4123-8123-123456789abc',installationId:'TEST_ONLY_INSTALL',binding:'a'.repeat(64),parent:{pid:123,creationTicks:'638980000000000000',executableSha256:'b'.repeat(64)},release:{version:'1.0.1',metadataSha256:'c'.repeat(64),packageSha256:'d'.repeat(64),mainSha256:'e'.repeat(64),updaterSha256:'f'.repeat(64),updaterCertificateSha256:'1'.repeat(64),publisherSignature:'authenticode'},policy:{revision:3,sha256:'2'.repeat(64)},witness:{revision:4,sha256:'3'.repeat(64)},timeFloor:{earliest:98000,sequence:2},expiresAt:100000};
  const evidence:any={schema:1,challenge:request.challenge,installationId:request.installationId,binding:request.binding,requestSha256:updateApplyRequestSha256(request),parent:{...request.parent,state:'exited'},time:{earliest:99000,latest:99010,sequence:2},policy:{...request.policy},witness:{...request.witness},decision:'authorized'};
  return{request,evidence};
}
test('well-formed synthetic after-exit evidence is never native qualification or an installation permit',()=>{
  const f=fixture(),r=inspectUpdateApplyEvidence(f.request,f.evidence);assert.equal(r.installable,false);assert.equal(r.nativeQualified,false);assert(Object.isFrozen(r));assert.equal(isQualifiedNativeUpdateTrust(r),false);
});
for(const [label,alter] of [
 ['parent still alive',(e:any)=>e.parent.state='running'],['reused parent PID',(e:any)=>e.parent.creationTicks='638980000000000001'],['substituted parent image',(e:any)=>e.parent.executableSha256='4'.repeat(64)],
 ['other request',(e:any)=>e.requestSha256='4'.repeat(64)],['other challenge',(e:any)=>e.challenge='replay'],['other installation',(e:any)=>e.installationId='OTHER'],['other binding',(e:any)=>e.binding='4'.repeat(64)],
 ['expired delayed apply',(e:any)=>e.time.latest=100000],['invalid UTC',(e:any)=>e.time.earliest=NaN],['excess uncertainty',(e:any)=>e.time.earliest=0],['invalid sequence',(e:any)=>e.time.sequence=-1],['time rollback',(e:any)=>e.time.earliest=97000],['sequence rollback',(e:any)=>e.time.sequence=1],
 ['policy revision drift',(e:any)=>e.policy.revision++],['policy digest drift',(e:any)=>e.policy.sha256='4'.repeat(64)],['witness rollback',(e:any)=>e.witness.revision--],['witness replacement',(e:any)=>e.witness.sha256='4'.repeat(64)],
 ['native refusal',(e:any)=>e.decision='revoked'],['truthy permit',(e:any)=>e.decision=true],['extra authority flag',(e:any)=>e.nativeQualified=true],
] as const)test('after-exit contract refuses '+label,()=>{const f=fixture();alter(f.evidence);assert.throws(()=>inspectUpdateApplyEvidence(f.request,f.evidence),/update-apply-contract-rejected/);});
test('request digest binds every executable, metadata and release version; changing request invalidates old reply',()=>{
  for(const key of ['version','metadataSha256','packageSha256','mainSha256','updaterSha256','updaterCertificateSha256']){
    const f=fixture(),changed=structuredClone(f.request);(changed.release as any)[key]=key==='version'?'1.0.2':'4'.repeat(64);
    assert.notEqual(updateApplyRequestSha256(changed),f.evidence.requestSha256);assert.throws(()=>inspectUpdateApplyEvidence(changed,f.evidence));
  }
});
test('invalid request identity and implicit signature-mode fallback are refused',()=>{
  for(const alter of [(r:any)=>r.release.publisherSignature='unknown',(r:any)=>r.release.updaterCertificateSha256='0'.repeat(64),(r:any)=>r.release.publisherSignature='ed25519-manifest',(r:any)=>r.witness={revision:-1,sha256:'absent'},(r:any)=>r.parent.pid=0,(r:any)=>r.release.version='01.0.0',(r:any)=>r.expiresAt=NaN]){
    const f=fixture();alter(f.request);assert.throws(()=>updateApplyRequestSha256(f.request));
  }
  const f=fixture();(f.request.release as any).publisherSignature='ed25519-manifest';(f.request.release as any).updaterCertificateSha256='0'.repeat(64);assert.equal(updateApplyRequestSha256(f.request).length,64);
});
test('property insertion order is irrelevant and async reply is never evidence',()=>{
  const f=fixture(),reordered={...f.request,parent:{executableSha256:f.request.parent.executableSha256,creationTicks:f.request.parent.creationTicks,pid:f.request.parent.pid}};
  assert.equal(updateApplyRequestSha256(reordered),updateApplyRequestSha256(f.request));assert.throws(()=>inspectUpdateApplyEvidence(f.request,Promise.resolve(f.evidence)));
});
test('uncloneable or throwing evidence is suppressed at the data-only boundary',()=>{const f=fixture();const e={get challenge(){throw Error('TEST_ONLY_PRIVATE_ERROR');}};assert.throws(()=>inspectUpdateApplyEvidence(f.request,e),/^Error: update-apply-contract-rejected$/);});
