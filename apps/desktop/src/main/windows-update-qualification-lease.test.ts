// Offline synthetic OS effects only. No helper, Squirrel, installation, profile,
// trusted-time acquisition, publisher signing, or provider operation is run.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as systemOs from 'node:os';
import { createHash } from 'node:crypto';
import { assertWindowsUpdateAcl, assertWindowsUpdateSignature, createWindowsUpdateNative, createWindowsUpdateOs, WINDOWS_UPDATE_DISPATCH,
  WINDOWS_QUALIFICATION_PHASES, WINDOWS_QUALIFICATION_FAILURES, type WindowsQualificationDiagnostic, type WindowsFileInspection, type WindowsUpdateNativeOptions, type WindowsUpdateOs, type ManualSquirrelLaunch } from './windows-update-native.js';
import type { AuthenticatedUpdateMetadata } from './windows-update-workflow.js';
import { WindowsManualUpdateAdapter, type InstalledUpdateNativeCapabilities } from './windows-manual-update-adapter.js';
import type { UpdateQualification } from './app-updates.js';
const roots:string[]=[],owner='S-1-5-21-111-222-333-1001',certificate='a'.repeat(64),updaterCertificate='b'.repeat(64);
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
afterEach(()=>{for(const dir of roots.splice(0)){assert.ok(path.isAbsolute(dir)&&path.dirname(dir)===path.resolve(systemOs.tmpdir())&&path.basename(dir).startsWith('TEST-ONLY-native-update-'));fs.rmSync(dir,{recursive:true,force:true});}});
function acl():WindowsFileInspection{return{currentSid:owner,ownerSid:owner,protected:true,rules:[{sid:owner,allow:true,rights:2032127},{sid:'S-1-5-32-544',allow:true,rights:2032127},{sid:'S-1-5-18',allow:true,rights:2032127},{sid:'S-1-1-0',allow:true,rights:1179817}]};}
function signed(version:string,cert=certificate):WindowsFileInspection{return{...acl(),signature:{status:'Valid',type:'Authenticode',certificateSha256:cert,productName:'MuxCode',originalFilename:'muxcode.exe',productVersion:version}};}
function pe(){const b=Buffer.alloc(256);b.writeUInt16LE(0x5a4d);b.writeUInt32LE(64,60);b.writeUInt32LE(0x4550,64);b.writeUInt16LE(0x8664,68);b.writeUInt16LE(0x20b,88);return b;}
function zip(rows:{name:string;bytes:Buffer;flags?:number;attributes?:number}[]):Buffer{
  const local:Buffer[]=[],central:Buffer[]=[];let offset=0;
  for(const r of rows){const name=Buffer.from(r.name);let crc=0xffffffff;for(const b of r.bytes){crc^=b;for(let n=0;n<8;n++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}crc=(crc^0xffffffff)>>>0;
    const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(r.flags??0,6);h.writeUInt32LE(crc,14);h.writeUInt32LE(r.bytes.length,18);h.writeUInt32LE(r.bytes.length,22);h.writeUInt16LE(name.length,26);
    const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(r.flags??0,8);c.writeUInt32LE(crc,16);c.writeUInt32LE(r.bytes.length,20);c.writeUInt32LE(r.bytes.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(r.attributes??0,38);c.writeUInt32LE(offset,42);
    local.push(h,name,r.bytes);central.push(c,name);offset+=h.length+name.length+r.bytes.length;}
  const dir=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(rows.length,8);end.writeUInt16LE(rows.length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,dir,end]);
}
function fixture(){
  const root=fs.mkdtempSync(path.join(systemOs.tmpdir(),'TEST-ONLY-native-update-'));roots.push(root);
  const staging=path.join(root,'update-staging'),app=path.join(root,'app-1.0.0');fs.mkdirSync(staging);fs.mkdirSync(app);fs.writeFileSync(path.join(app,'muxcode.exe'),pe());fs.writeFileSync(path.join(root,'Update.exe'),'SYNTHETIC updater never executed');
  const state={live:true,commit:undefined as (()=>void)|undefined,launches:[] as ManualSquirrelLaunch[],badAcl:false,badSignature:false,badParent:false,foreignWriter:'',version:'1.0.1',checks:0};
  const options:WindowsUpdateNativeOptions={identity:{installed:true,installationId:'TEST_ONLY_INSTALL',packageId:'muse_code_desktop_windows',platform:'win32',arch:'x64',channel:'stable',version:'1.0.0',certificateSha256:certificate},installRoot:root,directory:staging,ownerSid:owner,updaterSha256:sha(fs.readFileSync(path.join(root,'Update.exe'))),updaterCertificateSha256:updaterCertificate,powershellExecutable:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',maxArtifactBytes:8*1024*1024,
    barrier:{actionable:()=>state.live,async acquire(){return{snapshot:()=>({known:true,activityEpoch:1,dataRevision:1,running:false,approvalPending:false,pendingSend:false,stopping:false,persistencePending:false}),async flush(){return true;},release(){}};},requestQuit(commit){assert.equal(state.commit,undefined);state.commit=commit;}}};
  const os:WindowsUpdateOs={inspect(file,signature,parent){state.checks++;const value=signature?signed(file===path.join(app,'muxcode.exe')?'1.0.0':state.version,file===path.join(root,'Update.exe')?updaterCertificate:certificate):acl();
      if(state.badAcl)return{...value,protected:false};if(state.foreignWriter===file)return{...value,protected:false,rules:[...value.rules,{sid:'S-1-1-0',allow:true,rights:2}]};if(state.badSignature&&signature)return{...value,signature:{...value.signature!,status:'NotSigned'}};
      return{...value,...(parent?{parent:{pid:process.pid,startTicks:'638980000000000000',executable:state.badParent?path.join(app,'other.exe'):path.join(app,'muxcode.exe')}}:{})};},launch:r=>state.launches.push(r)};
  const rows=[{name:'muse_code_desktop_windows.nuspec',bytes:Buffer.from('<package><metadata><id>muse_code_desktop_windows</id><version>1.0.1</version></metadata></package>')},{name:'lib/net45/muxcode.exe',bytes:pe()},{name:'lib/net45/muxcode_ExecutionStub.exe',bytes:Buffer.from('SIGNED-METADATA-BOUND stub')},{name:'lib/net45/resources/app.asar',bytes:Buffer.from('SIGNED-METADATA-BOUND app')}];
  const file=path.join(staging,'muse_code_desktop_windows-1.0.1-full.nupkg');
  const write=(items=rows)=>{const bytes=zip(items);fs.writeFileSync(file,bytes);return{ok:true,issuer:'TEST_ONLY',keyId:'TEST_ONLY',metadataSha256:'c'.repeat(64),checkedAt:1,descriptor:{packageId:'muse_code_desktop_windows',platform:'win32',arch:'x64',channel:'stable',version:'1.0.1',artifactUrl:'https://example.test/1.0.1-full.nupkg',artifactBytes:bytes.length,sha256:sha(bytes),mainSha256:sha(pe()),expiresAt:100}} as AuthenticatedUpdateMetadata;};
  const receipt=write(),native=()=>createWindowsUpdateNative(options,os);
  return{root,staging,app,state,options,os,rows,file,write,receipt,native};
}
function large(x:ReturnType<typeof fixture>,main=false){
  if(main){const bytes=Buffer.alloc(2*1024*1024,0x5a);pe().copy(bytes);x.rows[1].bytes=bytes;}
  else x.rows[3].bytes=Buffer.alloc(2*1024*1024,0x5a);
  return x.write();
}
function nativeWithLog(x:ReturnType<typeof fixture>,log:WindowsQualificationDiagnostic[]){return createWindowsUpdateNative({...x.options,reportQualification:code=>log.push(code)},x.os);}
function validDiagnostic(code:string):boolean{return code==='qualification-complete'||WINDOWS_QUALIFICATION_PHASES.some(phase=>code==='qualification-'+phase||WINDOWS_QUALIFICATION_FAILURES.some(reason=>code==='qualification-refused-'+phase+'-'+reason));}

test('cheap chunk lease avoids per-chunk full physical callback while preserving qualification',async()=>{
 const x=fixture(),receipt=large(x),log:WindowsQualificationDiagnostic[]=[];let full=0,cheap=0;
 const q=await nativeWithLog(x,log).qualifyPackage(x.file,receipt,()=>{full++;return true;},()=>{cheap++;return true;});
 assert.equal(q.sha256,receipt.descriptor.sha256);assert.ok(full<64,{full,cheap}.toString());assert.ok(cheap>full*2,{full,cheap}.toString());
 assert.ok(log.includes('qualification-final-acl')&&log.includes('qualification-final-hash'));assert.equal(log.at(-1),'qualification-complete');assert.equal(x.state.launches.length,0);
});
test('legacy three-argument qualification retains full per-chunk checking',async()=>{
 const x=fixture(),receipt=large(x);let full=0;await x.native().qualifyPackage(x.file,receipt,()=>{full++;return true;});assert.ok(full>100);
});
test('mid-MAIN chunk cancellation cannot qualify or retain the extracted executable',async()=>{
 const x=fixture(),receipt=large(x,true),log:WindowsQualificationDiagnostic[]=[];let calls=0;
 await assert.rejects(nativeWithLog(x,log).qualifyPackage(x.file,receipt,()=>true,()=>++calls<40),/stale-qualification/);
 assert.deepEqual(fs.readdirSync(x.staging),[path.basename(x.file)]);assert.ok(log.includes('qualification-refused-archive-cancelled'));assert.equal(x.state.launches.length,0);
});
test('persistent installed MAIN mutation during an entry is refused at the next full boundary',async()=>{
 const x=fixture(),receipt=large(x);let calls=0,changed=false;
 await assert.rejects(x.native().qualifyPackage(x.file,receipt,()=>true,()=>{if(++calls===60){fs.appendFileSync(path.join(x.app,'muxcode.exe'),'changed');changed=true;}return true;}),/stale-qualification/);
 assert.equal(changed,true);assert.equal(x.state.launches.length,0);
});
test('persistent staged-package mutation during an entry is refused by the final hash',async()=>{
 const x=fixture(),receipt=large(x),log:WindowsQualificationDiagnostic[]=[];let calls=0,changed=false;
 await assert.rejects(nativeWithLog(x,log).qualifyPackage(x.file,receipt,()=>true,()=>{if(++calls===60){fs.appendFileSync(x.file,'changed');changed=true;}return true;}),/package-changed/);
 assert.equal(changed,true);assert.ok(log.includes('qualification-refused-final-hash-integrity'));assert.equal(x.state.launches.length,0);
});
test('mid-entry ACL revocation is refused at final fresh ACL observation',async()=>{
 const x=fixture(),receipt=large(x),log:WindowsQualificationDiagnostic[]=[];let calls=0;
 await assert.rejects(nativeWithLog(x,log).qualifyPackage(x.file,receipt,()=>true,()=>{if(++calls===60)x.state.badAcl=true;return true;}),/acl/);
 assert.ok(log.includes('qualification-refused-final-acl-acl'));assert.equal(x.state.launches.length,0);
});
test('closed MAIN admission revokes cheap streaming even if supplied callbacks stay true',async()=>{
 const x=fixture(),receipt=large(x);let calls=0;
 await assert.rejects(x.native().qualifyPackage(x.file,receipt,()=>true,()=>{if(++calls===60)x.state.live=false;return true;}),/stale-qualification/);
 assert.equal(x.state.launches.length,0);
});
test('diagnostic callback receives only fixed codes when native inspection throws private text',async()=>{
 const x=fixture(),log:WindowsQualificationDiagnostic[]=[];const original=x.os.inspect;let refuse=false;
 x.os.inspect=(...args)=>{if(refuse)throw Error('PRIVATE-PATH-AND-STDERR-DO-NOT-EXPORT');return original(...args);};
 const n=nativeWithLog(x,log);refuse=true;await assert.rejects(n.qualifyPackage(x.file,x.receipt,()=>true,()=>true));
 assert.equal(log.at(-1),'qualification-refused-preflight-refused');assert.ok(log.every(validDiagnostic));assert.ok(!JSON.stringify(log).includes('PRIVATE'));
});
test('throwing diagnostics cannot change successful qualification or final dispatch guards',async()=>{
 const x=fixture(),n=createWindowsUpdateNative({...x.options,reportQualification(){throw Error('diagnostic unavailable');}},x.os);
 const q=await n.qualifyPackage(x.file,x.receipt,()=>true,()=>true);x.state.live=false;assert.throws(()=>n.dispatchManualInstall(x.file,q,()=>true),/stale/);assert.equal(x.state.launches.length,0);
});
test('adapter supplies a lifetime-only lease and retains its separate full callback',async()=>{
 const x=fixture();let live=true,actionable=0,received=false;const bytes=fs.readFileSync(x.file);
 const native:InstalledUpdateNativeCapabilities={
  assertProtectedDirectory(){},actionable(){actionable++;return true;},
  async qualifyPackage(_file,_receipt,current,lease){
   assert.equal(typeof lease,'function');received=true;const before=actionable;
   for(let n=0;n<100;n++)assert.equal(lease!(),true);
   assert.equal(actionable,before);assert.equal(current(),true);assert.ok(actionable>before);
   live=false;assert.equal(lease!(),false);assert.equal(current(),false);throw Error('SYNTHETIC_LEASE_REVOKED');
  },
  async acquireRestartLock(){throw Error('not used');},dispatchManualInstall(){throw Error('not used');}
 };
 const adapter=new WindowsManualUpdateAdapter({identity:x.options.identity,directory:x.staging,maxArtifactBytes:x.options.maxArtifactBytes,native});
 const quarantine=await adapter.quarantine(()=>live);await quarantine.write(bytes);
 await assert.rejects(quarantine.qualify(x.receipt,()=>live),/SYNTHETIC_LEASE_REVOKED/);assert.equal(received,true);await quarantine.discard();
});
