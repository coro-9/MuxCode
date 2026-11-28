// Synthetic native capabilities only. Real task-owned disk I/O; no Windows
// installer, Authenticode assertion, protected ACL claim or production signer.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { WindowsManualUpdateAdapter, type InstalledUpdateNativeCapabilities } from './windows-manual-update-adapter.js';
import type { UpdateQualification } from './app-updates.js';
import type { AuthenticatedUpdateMetadata } from './windows-update-workflow.js';
const roots:string[]=[];
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
afterEach(()=>{for(const root of roots.splice(0)){assert.ok(path.basename(root).startsWith('TEST-ONLY-manual-update-'));fs.rmSync(root,{recursive:true,force:true});}});
function fixture() {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'TEST-ONLY-manual-update-'));roots.push(root);
  const bytes=Buffer.from('SYNTHETIC UPDATE BYTES NOT AN INSTALLER');
  const identity={installed:true as const,version:'1.0.0',installationId:'TEST_ONLY_INSTALL',packageId:'muse_code_desktop_windows' as const,platform:'win32' as const,arch:'x64' as const,channel:'stable' as const,certificateSha256:'c'.repeat(64)};
  const descriptor={schema:1 as const,issuer:'test-only',keyId:'TEST_ONLY',packageId:identity.packageId,platform:identity.platform,arch:identity.arch,channel:identity.channel,version:'1.0.1',artifactUrl:'https://github.com/TEST-ONLY/fixture/releases/download/v1.0.1/muse_code_desktop_windows-1.0.1-full.nupkg',artifactBytes:bytes.length,sha256:hash(bytes),mainSha256:hash(bytes),issuedAt:100,expiresAt:1000};
  const receipt:AuthenticatedUpdateMetadata={ok:true,descriptor,issuer:'test-only',keyId:'TEST_ONLY',metadataSha256:'a'.repeat(64),checkedAt:200};
  const qualification:UpdateQualification={sha256:descriptor.sha256,version:descriptor.version,packageId:identity.packageId,platform:identity.platform,arch:identity.arch,channel:identity.channel,certificateSha256:identity.certificateSha256};
  const f={root,bytes,identity,receipt,qualification,live:true,protected:true,held:false,released:0,dispatches:0,qualifiedFile:'',beforeQualify:undefined as undefined|((file:string)=>Promise<void>),beforeLock:undefined as undefined|(()=>Promise<void>),beforeFlush:undefined as undefined|(()=>Promise<void>),result:qualification};
  const native:InstalledUpdateNativeCapabilities={
    assertProtectedDirectory(dir){assert.equal(dir,root);if(!f.protected)throw Error('SYNTHETIC_ACL_DENIED');},
    actionable:()=>f.live,
    async qualifyPackage(file,_receipt,current){f.qualifiedFile=file;await f.beforeQualify?.(file);if(!current())throw Error('SYNTHETIC_STALE');return f.result;},
    async acquireRestartLock(current){f.held=true;await f.beforeLock?.();return{snapshot:()=>({known:true,activityEpoch:1,dataRevision:1,running:false,approvalPending:false,pendingSend:false,stopping:false,persistencePending:false}),async flush(){await f.beforeFlush?.();return true;},restartNow(){throw Error('GENERIC_RESTART_MUST_NOT_BE_USED');},release(){f.released++;f.held=false;}};},
    dispatchManualInstall(file,q,current){assert.ok(f.held);assert.ok(current());assert.equal(hash(fs.readFileSync(file)),q.sha256);f.dispatches++;},
  };
  const options={identity,directory:root,maxArtifactBytes:4096,native};
  return Object.assign(f,{native,options,adapter:new WindowsManualUpdateAdapter(options),current:()=>f.live});
}
async function prepared(f:ReturnType<typeof fixture>){const q=await f.adapter.quarantine(f.current);await q.write(f.bytes);const earned=await q.qualify(f.receipt,f.current);await f.adapter.prepareInstall(earned,f.current);await q.discard();return earned;}

test('manual real-disk preparation never installs; independent restart requires lock and exact artifact',async()=>{
  const f=fixture(),earned=await prepared(f);assert.equal(f.dispatches,0);assert.equal(f.adapter.autoApplyOnLaunch,false);
  const lock=await f.adapter.lockRestart(f.current);assert.equal(await lock.flush(),true);lock.restartNow({...earned});lock.release();
  assert.equal(f.dispatches,1);assert.equal(f.released,1);assert.equal(f.adapter.actionable(),false);assert.throws(()=>lock.restartNow(earned));
});
test('quarantine is single flight, bounded and unavailable after qualification',async()=>{
  const f=fixture(),q=await f.adapter.quarantine(f.current);await assert.rejects(f.adapter.quarantine(f.current),/busy/);
  await assert.rejects(q.write(Buffer.alloc(4097)),/write/);await q.write(f.bytes);await q.qualify(f.receipt,f.current);
  await assert.rejects(q.write(Buffer.from('extra')),/write/);await q.discard();await q.discard();assert.deepEqual(fs.readdirSync(f.root),[]);
});
for(const mode of ['size','hash','version','publisher'] as const)test(`qualification rejects ${mode} mismatch without preparation`,async()=>{
  const f=fixture(),q=await f.adapter.quarantine(f.current);await q.write(f.bytes);
  const receipt=structuredClone(f.receipt);
  if(mode==='size')(receipt.descriptor as any).artifactBytes++;
  if(mode==='hash')(receipt.descriptor as any).sha256='f'.repeat(64);
  if(mode==='version')(receipt.descriptor as any).version='1.0.0';
  if(mode==='publisher')f.result={...f.qualification,certificateSha256:'b'.repeat(64)};
  await assert.rejects(q.qualify(receipt,f.current));await q.discard();assert.equal(f.dispatches,0);assert.deepEqual(fs.readdirSync(f.root),[]);
});
test('stale during asynchronous native qualification cannot earn preparation',async()=>{
  const f=fixture(),q=await f.adapter.quarantine(f.current);await q.write(f.bytes);f.beforeQualify=async()=>{f.live=false;};
  await assert.rejects(q.qualify(f.receipt,f.current));await q.discard();assert.equal(f.dispatches,0);
});
test('native qualification mutation of exact package bytes is detected after await',async()=>{
  const f=fixture(),q=await f.adapter.quarantine(f.current);await q.write(f.bytes);f.beforeQualify=async file=>{fs.writeFileSync(file,Buffer.alloc(f.bytes.length,65));};
  await assert.rejects(q.qualify(f.receipt,f.current),/integrity/);await q.discard();assert.equal(f.dispatches,0);
});
test('forged structural qualification cannot prepare an unearned package',async()=>{
  const f=fixture();await assert.rejects(f.adapter.prepareInstall(f.qualification,f.current),/unearned/);assert.deepEqual(fs.readdirSync(f.root),[]);
});
test('earned qualification cannot outlive original generation through a replacement callback',async()=>{
  const f=fixture();let originalLive=true;const original=()=>originalLive;
  const q=await f.adapter.quarantine(original);await q.write(f.bytes);const earned=await q.qualify(f.receipt,original);originalLive=false;
  await assert.rejects(f.adapter.prepareInstall(earned,()=>true),/stale/);await q.discard();assert.equal(f.dispatches,0);assert.deepEqual(fs.readdirSync(f.root),[]);
});
test('prepared artifact cannot restart after original generation revokes with a fresh true callback',async()=>{
  const f=fixture();let originalLive=true;const original=()=>originalLive;
  const q=await f.adapter.quarantine(original);await q.write(f.bytes);const earned=await q.qualify(f.receipt,original);await f.adapter.prepareInstall(earned,original);await q.discard();originalLive=false;
  const lock=await f.adapter.lockRestart(()=>true);assert.throws(()=>lock.restartNow({...earned}),/stale/);lock.release();assert.equal(f.dispatches,0);
});
test('fresh requalification can replace a revoked preparation while keeping manual consent',async()=>{
  const f=fixture();let originalLive=true;const original=()=>originalLive;
  const q=await f.adapter.quarantine(original);await q.write(f.bytes);const earned=await q.qualify(f.receipt,original);await f.adapter.prepareInstall(earned,original);await q.discard();originalLive=false;
  const fresh=await prepared(f);assert.equal(f.dispatches,0);const lock=await f.adapter.lockRestart(f.current);lock.restartNow(fresh);lock.release();assert.equal(f.dispatches,1);
});
test('idempotent same-receipt preparation after adapter recreation needs fresh qualification and consent',async()=>{
  const f=fixture(),earned=await prepared(f),names=fs.readdirSync(f.root);const reopened=new WindowsManualUpdateAdapter(f.options);
  await assert.rejects(reopened.prepareInstall(earned,f.current),/unearned/);
  f.adapter=reopened;await prepared(f);assert.deepEqual(fs.readdirSync(f.root),names);assert.equal(f.dispatches,0);
});
test('prepared tamper is rejected at restart and bytes are never dispatched',async()=>{
  const f=fixture(),earned=await prepared(f),dir=path.join(f.root,fs.readdirSync(f.root)[0]!);const file=path.join(dir,fs.readdirSync(dir).find(n=>n.endsWith('.nupkg'))!);
  fs.writeFileSync(file,'tampered');const lock=await f.adapter.lockRestart(f.current);assert.throws(()=>lock.restartNow(earned),/integrity/);lock.release();assert.equal(f.dispatches,0);
});
test('preparation receipt tamper cannot authorize a restart',async()=>{
  const f=fixture(),earned=await prepared(f),dir=path.join(f.root,fs.readdirSync(f.root)[0]!);fs.writeFileSync(path.join(dir,'prepared.json'),'{}');
  const lock=await f.adapter.lockRestart(f.current);assert.throws(()=>lock.restartNow(earned));lock.release();assert.equal(f.dispatches,0);
});
test('missing protected-directory authority disables adapter rather than weakening ACL policy',async()=>{
  const f=fixture();f.protected=false;assert.equal(f.adapter.actionable(),false);await assert.rejects(f.adapter.quarantine(f.current));assert.equal(f.dispatches,0);
});
test('quarantine hardlink substitution fails before a write',async()=>{
  const f=fixture(),q=await f.adapter.quarantine(f.current),dir=path.join(f.root,fs.readdirSync(f.root)[0]!);const download=path.join(dir,'download.pending'),link=path.join(f.root,'alias');
  fs.linkSync(download,link);await assert.rejects(q.write(f.bytes),/link|replaced/);fs.unlinkSync(link);await q.discard();
});
test('junction ancestor is refused and outside bytes remain untouched',()=>{
  const f=fixture(),link=path.join(f.root,'linked');fs.symlinkSync(f.root,link,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>new WindowsManualUpdateAdapter({...f.options,directory:link}),/link/);fs.unlinkSync(link);assert.equal(f.dispatches,0);
});
test('unexpected quarantine child is retained with an explicit cleanup failure',async()=>{
  const f=fixture(),q=await f.adapter.quarantine(f.current),dir=path.join(f.root,fs.readdirSync(f.root)[0]!);fs.writeFileSync(path.join(dir,'unexpected'),'preserve');
  await assert.rejects(q.discard(),/unexpected/);assert.equal(fs.readFileSync(path.join(dir,'unexpected'),'utf8'),'preserve');
  fs.unlinkSync(path.join(dir,'unexpected'));await q.discard();
});
test('stale lock acquisition releases native admission exactly once',async()=>{
  const f=fixture();f.beforeLock=async()=>{f.live=false;};await assert.rejects(f.adapter.lockRestart(f.current),/stale/);assert.equal(f.held,false);assert.equal(f.released,1);
});
test('stale persistence flush cannot dispatch and lock release is idempotent',async()=>{
  const f=fixture(),earned=await prepared(f);f.beforeFlush=async()=>{f.live=false;};const lock=await f.adapter.lockRestart(f.current);
  await assert.rejects(lock.flush(),/stale/);assert.throws(()=>lock.restartNow(earned),/stale/);lock.release();lock.release();assert.equal(f.released,1);assert.equal(f.dispatches,0);
});
test('orphan prepared pending record is a recovery gate, never a next-launch apply request',async()=>{
  const f=fixture(),q=await f.adapter.quarantine(f.current);await q.write(f.bytes);const earned=await q.qualify(f.receipt,f.current);
  const dir=path.join(f.root,'prepared-'+earned.sha256);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'prepared.pending'),'crash evidence');
  await assert.rejects(f.adapter.prepareInstall(earned,f.current),/recovery-required/);await q.discard();assert.equal(f.dispatches,0);assert.equal(fs.readFileSync(path.join(dir,'prepared.pending'),'utf8'),'crash evidence');
});


test('F05 exact fsynced pending receipt recovers under freshly earned preparation authority',async()=>{
 const f=fixture(),q=await f.adapter.quarantine(f.current);await q.write(f.bytes);const earned=await q.qualify(f.receipt,f.current);
 await f.adapter.prepareInstall(earned,f.current);const directory=path.join(f.root,'prepared-'+earned.sha256),receipt=path.join(directory,'prepared.json'),pending=path.join(directory,'prepared.pending');
 const bytes=fs.readFileSync(receipt);fs.renameSync(receipt,pending);await f.adapter.prepareInstall(earned,f.current);
 assert.deepEqual(fs.readFileSync(receipt),bytes);assert.equal(fs.existsSync(pending),false);assert.equal(f.dispatches,0);await q.discard();
});
test('F05 invalid accepted digest never creates a durable preparation',async()=>{
 const f=fixture(),q=await f.adapter.quarantine(f.current);await q.write(f.bytes);const earned=await q.qualify(f.receipt,f.current);
 await assert.rejects(f.adapter.prepareInstall(earned,f.current,{metadataSha256:'a'.repeat(64),metadataJson:'{}',expiresAt:1}),/accepted-statement-invalid/);
 assert.equal(fs.readdirSync(f.root).some(n=>n.startsWith('accepted-')),false);await q.discard();assert.equal(f.dispatches,0);
});
