// Synthetic authorities and fake dispatch only; no Electron, installer or feed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { updateFixture } from './app-updates.fixture.js';
import { AppUpdateController } from './app-updates.js';
import { createAutomaticUpdateDriver } from './update-auto.js';
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
function prepared(){
  const f=updateFixture();let revoked=false,authorizations=0;
  const record={...f.ledger.read(),revision:1,version:'1.0.1',metadataSha256:hash(JSON.stringify(f.metadata))};f.setRecord(record);
  const qualification={sha256:f.metadata.sha256,version:'1.0.1',certificateSha256:f.adapter.identity.certificateSha256,packageId:'muse_code_desktop_windows' as const,platform:'win32' as const,arch:'x64' as const,channel:'stable' as const};
  f.adapter.resumePrepared=async()=>({qualification,metadataSha256:record.metadataSha256,expiresAt:f.metadata.expiresAt});
  f.adapter.prepareExitApply=(_q,current)=>()=>{assert(current());f.effects.push('TEST-ONLY-COMMITTED');};
  const controller=new AppUpdateController({...f.deps,authorize:claim=>{authorizations++;assert.equal(claim.metadataSha256,record.metadataSha256);if(revoked)throw Error('TEST-ONLY-REVOKED');return true;}});
  return{f,record,qualification,controller,revoke:()=>{revoked=true;},authorizations:()=>authorizations};
}
test('valid accepted package resumes locally, reauthorizes and commits exactly once',async()=>{
  const x=prepared();assert.equal((await x.controller.resumePrepared(()=>true)).state,'restart-awaiting-approval');assert.equal(x.f.requests.length,0);
  const commit=x.controller.exitApply(()=>true);assert(commit);commit();assert.throws(commit,/consumed/);assert.equal(x.f.effects.filter(s=>s==='TEST-ONLY-COMMITTED').length,1);assert(x.authorizations()>=3);
});
for(const kind of ['revoked','clock-failed','ledger-rebound','wrong-version','wrong-digest'])test('resume refuses '+kind+' without network or dispatch',async()=>{
  const x=prepared();if(kind==='revoked')x.revoke();if(kind==='clock-failed')x.f.now=NaN;
  if(kind==='ledger-rebound')x.f.setRecord({...x.record,binding:'f'.repeat(64)});if(kind==='wrong-version')x.qualification.version='0.9.0';
  if(kind==='wrong-digest')x.f.adapter.resumePrepared=async()=>({qualification:x.qualification,metadataSha256:'f'.repeat(64),expiresAt:x.f.metadata.expiresAt});
  assert.equal((await x.controller.resumePrepared(()=>true)).state,'blocked');assert.equal(x.controller.exitApply(()=>true),null);assert.equal(x.f.requests.length,0);assert(!x.f.effects.includes('TEST-ONLY-COMMITTED'));
});
test('expired preparation retains its floor and permits discovery without an apply permit',async()=>{
  const x=prepared();x.f.now=x.f.metadata.expiresAt;
  assert.equal((await x.controller.resumePrepared(()=>true)).state,'current');assert.equal(x.controller.exitApply(()=>true),null);
  assert.deepEqual(x.f.ledger.read(),x.record);assert.equal(x.f.requests.length,0);
  assert.equal((await x.controller.check(()=>true)).state,'blocked');assert.equal(x.f.requests.length,2);assert(!x.f.effects.includes('TEST-ONLY-COMMITTED'));
});
for(const kind of ['expiry','revocation','shutdown-revoked','clock-rollback'])test('delayed exit closure revalidates '+kind+' at the final boundary',async()=>{
  const x=prepared();await x.controller.resumePrepared(()=>true);let current=true;const commit=x.controller.exitApply(()=>current);assert(commit);
  if(kind==='expiry')x.f.now=x.f.metadata.expiresAt;if(kind==='revocation')x.revoke();if(kind==='shutdown-revoked')current=false;if(kind==='clock-rollback')x.f.now-=100;
  assert.throws(commit);assert(!x.f.effects.includes('TEST-ONLY-COMMITTED'));assert.throws(commit,/consumed/);
});
test('revocation while local preparation is awaiting prevents restart authorization',async()=>{
  const x=prepared();let release!:()=>void;const wait=new Promise<void>(r=>{release=r;});const resume=x.f.adapter.resumePrepared!;
  x.f.adapter.resumePrepared=async(...args)=>{await wait;return resume(...args);};const operation=x.controller.resumePrepared(()=>true);x.revoke();release();assert.equal((await operation).state,'blocked');
});
test('automatic startup remains once-only and a revoked local preparation blocks discovery',async()=>{
  const x=prepared();x.revoke();const driver=createAutomaticUpdateDriver({controller:()=>x.controller,running:()=>true});driver.begin();driver.begin();await new Promise(r=>setImmediate(r));
  assert(driver.began);assert.equal(driver.state().state,'blocked');assert.equal(x.f.requests.length,0);assert.equal(driver.exitApplyCommit(),null);driver.dispose();
});
test('Promise-shaped authorization cannot offer or stage an update',async()=>{
  const f=updateFixture(),controller=new AppUpdateController({...f.deps,authorize:(()=>Promise.resolve(true)) as any});
  assert.equal((await controller.check(()=>true)).state,'blocked');assert.equal(f.effects.length,0);
});
test('new work during a manual flush prevents dispatch despite a valid trust policy',async()=>{
  const x=prepared();await x.controller.resumePrepared(()=>true);const state=x.controller.snapshot();assert.equal(state.state,'restart-awaiting-approval');if(state.state!=='restart-awaiting-approval')throw Error();
  x.f.activityChanged=true;assert.equal((await x.controller.action({kind:'restart',token:state.restartId,approved:true},()=>true)).state,'blocked');assert(!x.f.effects.includes('fake-restart'));
});
test('revocation during manual persistence prevents dispatch',async()=>{
  const x=prepared();await x.controller.resumePrepared(()=>true);const state=x.controller.snapshot();if(state.state!=='restart-awaiting-approval')throw Error();
  const original=x.f.adapter.lockRestart;x.f.adapter.lockRestart=async current=>{const lock=await original(current);return{...lock,flush:async()=>{const saved=await lock.flush();x.revoke();return saved;}};};
  assert.equal((await x.controller.action({kind:'restart',token:state.restartId,approved:true},()=>true)).state,'blocked');assert(!x.f.effects.includes('fake-restart'));
});
test('revocation during download prevents durable acceptance and preparation',async()=>{
  const f=updateFixture();let revoked=false;const controller=new AppUpdateController({...f.deps,authorize:()=>{if(revoked)throw Error('revoked');return true;}});
  const state=await controller.check(()=>true);if(state.state!=='verified-available')throw Error();
  f.beforeHop=async url=>{if(url.endsWith('.nupkg'))revoked=true;};
  assert.equal((await controller.action({kind:'download-install',token:state.offerId,approved:true},()=>true)).state,'blocked');assert.equal(f.ledger.read().version,'1.0.0');assert(!f.effects.includes('fake-prepare-install'));
});
test('truncated download cannot be accepted even with successful publisher authorization',async()=>{
  const f=updateFixture(),controller=new AppUpdateController({...f.deps,authorize:()=>true});const state=await controller.check(()=>true);if(state.state!=='verified-available')throw Error();
  f.modifyHop=(hop,url)=>url.endsWith('.nupkg')?{...hop,body:(async function*(){yield f.payload.subarray(0,10);})()}:hop;
  assert.equal((await controller.action({kind:'download-install',token:state.offerId,approved:true},()=>true)).state,'blocked');assert.equal(f.ledger.read().version,'1.0.0');assert(!f.effects.includes('fake-prepare-install'));
});
