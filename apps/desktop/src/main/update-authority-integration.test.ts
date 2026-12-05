import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { inspectAuthorityPackage } from './windows-update-native.js';
import { isQualifiedNativeUpdateTrust } from './update-trust-client.js';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { assertAuthorityAncestorAcl } from './windows-protected-update-authority.js';
import type { WindowsFileInspection } from './windows-update-native.js';
const ancestorAcl=(rights:number,inheritOnly:boolean,ownerSid='S-1-5-18'):WindowsFileInspection=>({currentSid:'S-1-5-21-1-2-3-1001',ownerSid,protected:false,rules:[{sid:'S-1-5-11',allow:true,rights,inheritOnly}]});
test('inherit-only ancestor ACE grants no access to that existing directory',()=>assert.doesNotThrow(()=>assertAuthorityAncestorAcl(ancestorAcl(-536805376,true))));
test('effective ancestor delete remains refused',()=>assert.throws(()=>assertAuthorityAncestorAcl(ancestorAcl(-536805376,false))));
test('effective generic all ancestor grant remains refused',()=>assert.throws(()=>assertAuthorityAncestorAcl(ancestorAcl(0x10000000,false))));
test('ancestor create-child permission cannot replace protected existing child',()=>assert.doesNotThrow(()=>assertAuthorityAncestorAcl(ancestorAcl(4,false))));
test('untrusted ancestor owner cannot change the DACL',()=>assert.throws(()=>assertAuthorityAncestorAcl(ancestorAcl(0,false,'S-1-5-21-1-2-3-1001'))));
test('Windows servicing ownership is recognized only as an ancestor owner',()=>assert.doesNotThrow(()=>assertAuthorityAncestorAcl(ancestorAcl(4,false,'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'))));
test('missing native ACE scope is refused',()=>assert.throws(()=>assertAuthorityAncestorAcl({ ...ancestorAcl(65536,true),rules:[{sid:'S-1-5-11',allow:true,rights:65536}]})));
const roots:string[]=[];
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
afterEach(()=>{for(const root of roots.splice(0)){assert(root.startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(root).startsWith('TEST-ONLY-authority-'));fs.rmSync(root,{recursive:true});}});
function zip(rows:{name:string;bytes:Buffer}[]):Buffer {
  const local:Buffer[]=[],central:Buffer[]=[];let offset=0;
  for(const row of rows){const name=Buffer.from(row.name);let crc=0xffffffff;for(const byte of row.bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}crc=(crc^0xffffffff)>>>0;
    const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt32LE(crc,14);h.writeUInt32LE(row.bytes.length,18);h.writeUInt32LE(row.bytes.length,22);h.writeUInt16LE(name.length,26);
    const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt32LE(crc,16);c.writeUInt32LE(row.bytes.length,20);c.writeUInt32LE(row.bytes.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
    local.push(h,name,row.bytes);central.push(c,name);offset+=h.length+name.length+row.bytes.length;
  }
  const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(rows.length,8);end.writeUInt16LE(rows.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,directory,end]);
}
function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'TEST-ONLY-authority-'));roots.push(root);
  const installed=path.join(root,'app-1.0.2');fs.mkdirSync(path.join(installed,'resources'),{recursive:true});
  const main=Buffer.alloc(256);main.writeUInt16LE(0x5a4d);main.writeUInt32LE(64,60);main.writeUInt32LE(0x4550,64);main.writeUInt16LE(0x8664,68);main.writeUInt16LE(0x20b,88);
  const rows=[{name:'muse_code_desktop_windows.nuspec',bytes:Buffer.from('<?xml version="1.0"?><package><metadata><id>muse_code_desktop_windows</id><version>1.0.2</version></metadata></package>')},
    {name:'lib/net45/muxcode.exe',bytes:main},{name:'lib/net45/muxcode_ExecutionStub.exe',bytes:Buffer.from('synthetic stub')},
    {name:'lib/net45/resources/app.asar',bytes:Buffer.from('synthetic application bytes')},{name:'lib/net45/empty.dat',bytes:Buffer.alloc(0)}];
  for(const row of rows.filter(r=>r.name.startsWith('lib/net45/')))fs.writeFileSync(row.name==='lib/net45/muxcode_ExecutionStub.exe'?path.join(root,'muxcode.exe'):path.join(installed,row.name.slice(10)),row.bytes);
  const file=path.join(root,'muse_code_desktop_windows-1.0.2-full.nupkg');fs.writeFileSync(file,zip([{name:'lib/',bytes:Buffer.alloc(0)},{name:'lib/net45/',bytes:Buffer.alloc(0)},{name:'lib/net45/resources/',bytes:Buffer.alloc(0)},...rows]));
  return{root,installed,file,rows,mainSha:hash(main),asarSha:hash(rows[3].bytes)};
}
test('native factory stays disabled with unprovisioned immutable pins',async()=>{
  const localRequire=createRequire(path.resolve('package.json'));
  const esbuild: typeof import('esbuild') = localRequire('esbuild');
  let usedUnprovisionedPins=false;
  const result=await esbuild.build({
    entryPoints:['apps/desktop/src/main/update-trust-client.ts'],bundle:true,platform:'node',format:'cjs',write:false,
    plugins:[{name:'unprovisioned-authority-fixture',setup(build){
      build.onLoad({filter:/[\\/]update-authority\.generated\.ts$/},()=>{
        usedUnprovisionedPins=true;
        return {contents:'export const WINDOWS_UPDATE_AUTHORITY = null;',loader:'ts'};
      });
    }}],
  });
  const fixture={exports:{} as {openQualifiedWindowsUpdateTrust?:()=>unknown}};
  assert.ok(usedUnprovisionedPins);
  runInNewContext(result.outputFiles[0].text,{module:fixture,require:localRequire,process,Buffer,URL,TextEncoder,TextDecoder,structuredClone});
  assert.equal(fixture.exports.openQualifiedWindowsUpdateTrust!(),null);
  assert.equal(isQualifiedNativeUpdateTrust({nativeQualified:true}),false);
});
test('authority derives ASAR identity from complete package',async()=>{const f=fixture();assert.deepEqual(await inspectAuthorityPackage(f.file,'1.0.2',f.mainSha),{asarSha256:f.asarSha});});
test('installed audit checks all payload files including empty entries',async()=>{const f=fixture();assert.deepEqual(await inspectAuthorityPackage(f.file,'1.0.2',f.mainSha,f.installed,'a'.repeat(64)),{asarSha256:f.asarSha,installedFiles:4});});
test('installed ASAR tampering is refused',async()=>{const f=fixture();fs.writeFileSync(path.join(f.installed,'resources/app.asar'),'tampered');await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha,f.installed,'a'.repeat(64)));});
test('missing zero-byte payload is refused',async()=>{const f=fixture();fs.unlinkSync(path.join(f.installed,'empty.dat'));await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha,f.installed,'a'.repeat(64)));});
test('real Squirrel root stub is authenticated separately from version payload',async()=>{const f=fixture();fs.writeFileSync(path.join(f.root,'muxcode.exe'),'tampered root stub');await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha,f.installed,'a'.repeat(64)));});
test('unexpected injectable DLL is refused',async()=>{const f=fixture();fs.writeFileSync(path.join(f.installed,'version.dll'),'untrusted');await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha,f.installed,'a'.repeat(64)));});
test('Squirrel helper exception requires exact updater identity',async()=>{const f=fixture(),helper=Buffer.from('synthetic updater');fs.writeFileSync(path.join(f.installed,'squirrel.exe'),helper);await inspectAuthorityPackage(f.file,'1.0.2',f.mainSha,f.installed,hash(helper));await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha,f.installed,'a'.repeat(64)));});
test('production enrollment binds the installed updater to its signed package helper', async () => {
  const f = fixture();
  const helper = Buffer.from('synthetic branded updater');
  const digest = hash(helper);
  const inspect = (pin: string) => inspectAuthorityPackage(f.file, '1.0.2', f.mainSha, f.installed, pin, undefined, true);
  await assert.rejects(inspect(digest), /authority-package-updater-pin/);
  fs.writeFileSync(path.join(f.installed, 'squirrel.exe'), helper);
  fs.writeFileSync(f.file, zip([...f.rows, { name: 'lib/net45/squirrel.exe', bytes: helper }]));
  assert.deepEqual(await inspect(digest), { asarSha256: f.asarSha, installedFiles: 5, runtimeUpdaterSha256: digest });
  await assert.rejects(inspect('0'.repeat(64)), /authority-package-updater-pin/);
});
test('different signed MAIN digest is refused',async()=>{const f=fixture();await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2','f'.repeat(64)));});
test('directory entries with content are refused',async()=>{const f=fixture();fs.writeFileSync(f.file,zip([{name:'lib/',bytes:Buffer.from('x')},...f.rows]));await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha));});
for(const before of [true,false])test(`file cannot alias payload ancestor (${before?'before':'after'} children)`,async()=>{const f=fixture(),file={name:'lib/net45/resources',bytes:Buffer.from('file')};fs.writeFileSync(f.file,zip(before?[file,...f.rows]:[...f.rows,file]));await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha));});
test('file/directory aliases are refused',async()=>{const f=fixture();fs.writeFileSync(f.file,zip([{name:'lib/net45/empty.dat/',bytes:Buffer.alloc(0)},...f.rows]));await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha));});
test('additional execution stub cannot escape version root',async()=>{const f=fixture();fs.writeFileSync(f.file,zip([...f.rows,{name:'lib/net45/unexpected_ExecutionStub.exe',bytes:Buffer.from('stub')}]));await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha));});
test('required MAIN cannot be replaced by an empty directory',async()=>{const f=fixture();fs.writeFileSync(f.file,zip(f.rows.map(r=>r.name==='lib/net45/muxcode.exe'?{name:r.name+'/',bytes:Buffer.alloc(0)}:r)));await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha));});
test('required MAIN case alias cannot skip executable verification',async()=>{const f=fixture();fs.writeFileSync(f.file,zip(f.rows.map(r=>r.name==='lib/net45/muxcode.exe'?{name:'lib/net45/MUXCODE.EXE',bytes:r.bytes}:r)));await assert.rejects(inspectAuthorityPackage(f.file,'1.0.2',f.mainSha));});
