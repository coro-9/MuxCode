// OFFLINE SYNTHETIC E2E. Real signatures, real file staging and existing archive
// qualifier; synthetic ACL/witness/clock/Authenticode/native effects. No install.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createInstalledUpdateController, createPublisherInstalledUpdateController, createPublisherInstalledUpdateControllerAsync, type InstalledUpdateCapabilities, type WindowsInstalledUpdateProvisioning } from './installed-update-runtime.js';
import { installedUpdateBinding } from './installed-update-binding.js';
import { githubUpdateBinding } from './github-update-discovery.js';
import { updateFixture } from './app-updates.fixture.js';
import type { UpdateQualification } from './app-updates.js';

test('protected authority refusals keep updates disabled and preserve the specific reason', async () => {
  for (const reason of ['authority-protection', 'authority-helper-absent', 'authority-bootstrap', 'authority-identity', 'authority-observation', 'authority-executable'] as const) {
    const controller = await createPublisherInstalledUpdateControllerAsync(null, undefined, {}, undefined, reason);
    assert.deepEqual(await controller.check(() => true), { state: 'disabled', reason });
  }
});

const roots:string[]=[];
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
afterEach(()=>{for(const root of roots.splice(0)){assert.ok(path.basename(root).startsWith('TEST-ONLY-installed-runtime-'));fs.rmSync(root,{recursive:true,force:true});}});
function zip(rows:{path:string;data:Buffer}[]):Buffer {
  const local:Buffer[]=[],central:Buffer[]=[];let offset=0;
  for(const r of rows){const name=Buffer.from(r.path);let crc=0xffffffff;for(const b of r.data){crc^=b;for(let n=0;n<8;n++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}crc=(crc^0xffffffff)>>>0;
    const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt32LE(crc,14);h.writeUInt32LE(r.data.length,18);h.writeUInt32LE(r.data.length,22);h.writeUInt16LE(name.length,26);
    const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt32LE(crc,16);c.writeUInt32LE(r.data.length,20);c.writeUInt32LE(r.data.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
    local.push(h,name,r.data);central.push(c,name);offset+=h.length+name.length+r.data.length;
  }
  const dir=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(rows.length,8);end.writeUInt16LE(rows.length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,dir,end]);
}
function fixture(){
  const f=updateFixture(),root=fs.mkdtempSync(path.join(os.tmpdir(),'TEST-ONLY-installed-runtime-'));roots.push(root);
  const state={installedVersion:'1.0.0',live:true,held:false,dispatches:[] as string[],releaseCount:0,qualified:0,failPrepare:false,changedDuringFlush:false,signatureBad:false,shutdownCurrent:undefined as (()=>boolean)|undefined};
  const inventories=new Map<string,{path:string;data:Buffer}[]>();
  const publish=(version:string)=>{
    const rows=[{path:'muse_code_desktop_windows.nuspec',data:Buffer.from(`<package><metadata><id>muse_code_desktop_windows</id><version>${version}</version></metadata></package>`)},{path:'lib/net45/muxcode.exe',data:Buffer.from('SYNTHETIC NOT A PE '+version)}];
    inventories.set(version,rows);f.payload=zip(rows);const dir=`https://github.com/TEST-ONLY/offline-fixture/releases/download/v${version}/`;
    Object.assign(f.metadata,{version,artifactUrl:dir+`muse_code_desktop_windows-${version}-full.nupkg`,artifactBytes:f.payload.length,sha256:sha(f.payload)});f.envelope=undefined;
    f.releaseHint={draft:false,prerelease:false,tag_name:'v'+version,html_url:`https://github.com/TEST-ONLY/offline-fixture/releases/tag/v${version}`,assets:[
      {name:'muxcode-update.json',state:'uploaded',content_type:'application/json',size:f.encode(f.metadata).length,browser_download_url:dir+'muxcode-update.json'},
      {name:`muse_code_desktop_windows-${version}-full.nupkg`,state:'uploaded',content_type:'application/octet-stream',size:f.payload.length,browser_download_url:f.metadata.artifactUrl},
    ]};
  };
  // Explicit synthetic policy capability; never native authorization.
  const capabilities=():InstalledUpdateCapabilities=>({authorize:()=>true,identity:{...f.adapter.identity,version:state.installedVersion},directory:root,maxArtifactBytes:f.source.publisher.maxArtifactBytes,clock:()=>f.now,ledger:f.ledger,transport:f.transport,
    native:{assertProtectedDirectory(dir){assert.equal(dir,root);},actionable:()=>state.live,
      async qualifyPackage(file,receipt,current){
        assert.ok(current());const rows=inventories.get(receipt.descriptor.version)!;
        const {qualifyUpdatePackage}=await import(pathToFileURL(path.join(process.cwd(),'scripts/windows/qualify-update-package.mjs')).href);
        const result=await qualifyUpdatePackage(file,{schema:1,packageId:'muse_code_desktop_windows',platform:'win32',arch:'x64',version:receipt.descriptor.version,installedVersion:state.installedVersion,sourceManifestSha256:'a'.repeat(64),files:rows.map(r=>({path:r.path,bytes:r.data.length,sha256:sha(r.data)}))});
        assert.equal(result.status,'OFFLINE_INVENTORY_MATCH');assert.equal(result.installable,false);assert.equal(result.windowsSignature,'NOT_VERIFIED');assert.equal(result.archiveSha256,receipt.descriptor.sha256);assert.ok(current());state.qualified++;
        return {...receipt.descriptor,certificateSha256:state.signatureBad?'b'.repeat(64):f.source.publisherCertificateSha256};
      },
      async acquireRestartLock(current){assert.ok(current());state.shutdownCurrent=current;assert.equal(state.held,false);state.held=true;let flushed=false;return{
        snapshot:()=>({known:true,activityEpoch:flushed&&state.changedDuringFlush?2:1,dataRevision:1,running:false,approvalPending:false,pendingSend:false,stopping:false,persistencePending:false}),
        async flush(){flushed=true;return true;},restartNow(){throw Error('GENERIC_RESTART_UNUSED');},release(){state.held=false;state.releaseCount++;},
      };},
      dispatchManualInstall(file,q,current){assert.ok(current());assert.ok(state.held);assert.equal(sha(fs.readFileSync(file)),q.sha256);if(state.failPrepare)throw Error('SYNTHETIC_DISPATCH_FAILURE');state.dispatches.push(q.version);state.installedVersion=q.version;},
    }});
  publish('1.0.1');
  const controller=()=>createInstalledUpdateController(f.source,capabilities());
  return{f,root,state,publish,capabilities,controller,current:()=>state.live};
}
async function download(x:ReturnType<typeof fixture>,controller=x.controller()){
  const offered=await controller.check(x.current);assert.equal(offered.state,'verified-available');if(offered.state!=='verified-available')throw Error('offer missing');
  const prepared=await controller.action({kind:'download-install',token:offered.offerId,approved:true},x.current);assert.equal(prepared.state,'restart-awaiting-approval');
  return{controller,prepared};
}
async function install(x:ReturnType<typeof fixture>){const {controller,prepared}=await download(x);if(prepared.state!=='restart-awaiting-approval')throw Error('restart missing');await controller.action({kind:'restart',token:prepared.restartId,approved:true},x.current);}

test('E2E two-version 1.0.0 to 1.0.1 to 1.0.2 retains the same protected installation ledger',async()=>{
  const x=fixture(),binding=x.f.ledger.read().binding;await install(x);assert.deepEqual(x.state.dispatches,['1.0.1']);assert.equal(x.f.ledger.read().version,'1.0.1');
  x.publish('1.0.2');await install(x);assert.deepEqual(x.state.dispatches,['1.0.1','1.0.2']);assert.equal(x.f.ledger.read().version,'1.0.2');assert.equal(x.f.ledger.read().revision,2);assert.equal(x.f.ledger.read().binding,binding);assert.equal(x.state.qualified,2);assert.equal(x.state.held,false);
  x.publish('1.0.1');const downgrade=await x.controller().check(x.current);assert.notEqual(downgrade.state,'verified-available');assert.equal(x.state.dispatches.length,2);
});
test('E2E queued shutdown security callback stays valid after adapter dispatch but rejects expiry',async()=>{
  const x=fixture();await install(x);assert.equal(x.state.shutdownCurrent!(),true);
  x.f.now=x.f.metadata.expiresAt;assert.equal(x.state.shutdownCurrent!(),false);
});
test('E2E queued shutdown rejects ledger revision drift before normal Phase B',async()=>{
  const x=fixture();await install(x);assert.equal(x.state.shutdownCurrent!(),true);
  x.f.setRecord({...x.f.ledger.read(),revision:x.f.ledger.read().revision+1});assert.equal(x.state.shutdownCurrent!(),false);
});
test('E2E queued shutdown rejects clock rollback and original generation revocation',async()=>{
  const x=fixture();await install(x);assert.equal(x.state.shutdownCurrent!(),true);x.f.now--;assert.equal(x.state.shutdownCurrent!(),false);
  const y=fixture();await install(y);assert.equal(y.state.shutdownCurrent!(),true);y.state.live=false;assert.equal(y.state.shutdownCurrent!(),false);
});
test('E2E prepared failure/reopen requires a fresh earned offer and consent, never auto-applies',async()=>{
  const x=fixture(),first=await download(x);assert.equal(x.f.ledger.read().version,'1.0.1');assert.equal(x.state.dispatches.length,0);
  first.controller.invalidate();const reopened=x.controller();assert.equal(reopened.snapshot().state,'unconfigured');assert.equal(x.state.dispatches.length,0);
  const second=await download(x,reopened);assert.notDeepEqual(second.prepared,first.prepared);if(second.prepared.state!=='restart-awaiting-approval')throw Error('restart missing');
  await reopened.action({kind:'restart',token:second.prepared.restartId,approved:true},x.current);assert.deepEqual(x.state.dispatches,['1.0.1']);
});
test('E2E restart activity change refuses native dispatch and preserves accepted floor',async()=>{
  const x=fixture(),{controller,prepared}=await download(x);x.state.changedDuringFlush=true;if(prepared.state!=='restart-awaiting-approval')throw Error('restart missing');
  assert.equal((await controller.action({kind:'restart',token:prepared.restartId,approved:true},x.current)).state,'blocked');assert.equal(x.state.dispatches.length,0);assert.equal(x.state.held,false);assert.equal(x.f.ledger.read().version,'1.0.1');
});
test('E2E actual package inventory pass with wrong synthetic publisher is rejected before ledger acceptance',async()=>{
  const x=fixture();x.state.signatureBad=true;const c=x.controller(),s=await c.check(x.current);assert.equal(s.state,'verified-available');if(s.state!=='verified-available')throw Error('offer missing');
  assert.equal((await c.action({kind:'download-install',token:s.offerId,approved:true},x.current)).state,'blocked');assert.equal(x.f.ledger.read().revision,0);assert.equal(x.state.dispatches.length,0);assert.deepEqual(fs.readdirSync(x.root),[]);
});
test('E2E payload mutation after signed metadata fails before package/native qualification',async()=>{
  const x=fixture(),c=x.controller(),s=await c.check(x.current);if(s.state!=='verified-available')throw Error('offer missing');x.f.payload=Buffer.alloc(x.f.payload.length,65);
  assert.equal((await c.action({kind:'download-install',token:s.offerId,approved:true},x.current)).state,'blocked');assert.equal(x.state.qualified,0);assert.equal(x.f.ledger.read().revision,0);assert.deepEqual(fs.readdirSync(x.root),[]);
});
test('stable binding excludes only installed version; publisher and installation domains remain distinct',()=>{
  const x=fixture(),identity=x.capabilities().identity,binding=installedUpdateBinding(x.f.source,identity);
  assert.equal(installedUpdateBinding(x.f.source,{...identity,version:'1.0.2'}),binding);
  for(const patch of [{installationId:'OTHER_INSTALL'},{certificateSha256:'d'.repeat(64)},{channel:'beta'}])assert.notEqual(installedUpdateBinding(x.f.source,{...identity,...patch} as typeof identity),binding);
  assert.notEqual(installedUpdateBinding({...x.f.source,repository:'other'},identity),binding);
});
test('legacy version-bound ledger is refused without reset or migration',async()=>{
  const x=fixture(),legacy={...x.f.ledger.read(),binding:githubUpdateBinding(x.f.source,JSON.stringify(x.capabilities().identity))};x.f.setRecord(legacy);
  assert.equal((await x.controller().check(x.current)).state,'blocked');assert.deepEqual(x.f.ledger.read(),legacy);assert.equal(x.f.requests.length,0);
});
test('production factory without a MAIN barrier stays disabled and touches no installed capabilities',async()=>{
  const x=fixture();let calls=0;
  const cap=new Proxy({} as WindowsInstalledUpdateProvisioning,{get(){calls++;throw Error('NO ACCESS');},ownKeys(){calls++;throw Error('NO ACCESS');}});
  const c=createPublisherInstalledUpdateController(cap);
  assert.deepEqual(await c.check(()=>true),{state:'disabled',reason:'installed-security-capability-unconfigured'});
  assert.equal(calls,0);assert.equal(x.f.requests.length,0);assert.deepEqual(fs.readdirSync(x.root),[]);
});
test('invalid installed native capability yields disabled zero-network state',async()=>{
  const x=fixture(),cap=x.capabilities();cap.native!.assertProtectedDirectory=()=>{throw Error('SYNTHETIC_ACL_UNAVAILABLE');};
  const c=createInstalledUpdateController(x.f.source,cap);assert.equal((await c.check(()=>true)).state,'disabled');assert.equal(x.f.requests.length,0);assert.equal(x.state.dispatches.length,0);
});

for (const missing of [undefined, null, true, Promise.resolve(true)]) test('installed composition refuses absent or nonfunction authorization: '+String(missing), async()=>{
  const x=fixture();const cap={...x.capabilities(),authorize:missing} as unknown as InstalledUpdateCapabilities;
  let reads=0;cap.native!.assertProtectedDirectory=()=>{reads++;};
  const controller=createInstalledUpdateController(x.f.source,cap);
  assert.equal((await controller.check(()=>true)).state,'disabled');assert.equal(reads,0);assert.equal(x.f.requests.length,0);assert.equal(x.state.dispatches.length,0);
});
test('installed composition honors revocation and rejects Promise-shaped authorization',async()=>{
  for(const authorize of [()=>{throw Error('TEST_ONLY_REVOKED');},()=>Promise.resolve(true)]){
    const x=fixture(),cap={...x.capabilities(),authorize} as unknown as InstalledUpdateCapabilities;
    const controller=createInstalledUpdateController(x.f.source,cap);const result=await controller.check(()=>true);
    assert.notEqual(result.state,'verified-available');assert.equal(x.state.dispatches.length,0);assert.equal(x.f.ledger.read().revision,0);
  }
});
