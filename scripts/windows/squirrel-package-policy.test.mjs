import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { NtExecutable, NtExecutableResource } from 'pe-library';
import { installedEntryPolicy, nupkgEntryPolicy } from './validate-package-inputs.mjs';
import { validateSquirrelStub } from './squirrel-stub-policy.mjs';
import { needsProtectedLauncher, verifyProtectedLauncher } from './protected-update-launcher.mjs';
import { validateNupkgPayload, readArchivedPayload } from './nupkg-payload.mjs';
import { SQUIRREL_UPDATER_PINS, validateSquirrelUpdater } from './squirrel-updater-policy.mjs';
const require=createRequire(import.meta.url),template=readFileSync(require.resolve('electron-winstaller/vendor/StubExecutable.exe'));
const updaterInputs={version:require('electron-winstaller/package.json').version,
 vendor:readFileSync(require.resolve('electron-winstaller/vendor/Squirrel.exe')),
 editor:readFileSync(require.resolve('electron-winstaller/vendor/rcedit.exe')),
 icon:readFileSync(new URL('../../apps/desktop/assets/icon.ico',import.meta.url))};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
for(const key of ['vendor','editor','icon'])assert.equal(hash(updaterInputs[key]),SQUIRREL_UPDATER_PINS[key]);
assert.equal(updaterInputs.version,SQUIRREL_UPDATER_PINS.installerVersion);
const brandedRoot=mkdtempSync(join(tmpdir(),'muxcode-branded-updater-')),brandedPath=join(brandedRoot,'Squirrel.exe');
after(()=>{assert(resolve(brandedRoot).startsWith(resolve(tmpdir())+sep));assert(brandedRoot.includes('muxcode-branded-updater-'));rmSync(brandedRoot,{recursive:true,force:true});});
writeFileSync(brandedPath,updaterInputs.vendor);
execFileSync(require.resolve('electron-winstaller/vendor/rcedit.exe'),[brandedPath,'--set-icon',fileURLToPath(new URL('../../apps/desktop/assets/icon.ico',import.meta.url))],{windowsHide:true,timeout:10000,stdio:'pipe'});
const brandedUpdater=readFileSync(brandedPath);
const app=template;
const stub=Buffer.from(template),resourceSection=NtExecutable.from(template).getAllSections().find(section=>section.info.name==='.rsrc');
const resourceStart=resourceSection.info.pointerToRawData;
const syntheticPayloads=[];
function copyCodepages(offset=0){
  const start=resourceStart+offset,count=stub.readUInt16LE(start+12)+stub.readUInt16LE(start+14);
  stub.writeUInt32LE(0,start);stub.writeUInt32LE(0,start+4);stub.writeUInt32LE(4,start+8);
  for(let i=0;i<count;i++){const target=stub.readUInt32LE(start+16+i*8+4);if(target&0x80000000)copyCodepages(target&0x7fffffff);else {stub.writeUInt32LE(1252,resourceStart+target+8);syntheticPayloads.push({offset:stub.readUInt32LE(resourceStart+target)-resourceSection.info.virtualAddress,size:stub.readUInt32LE(resourceStart+target+4)});}}
}
copyCodepages();
for(const payload of syntheticPayloads){const end=payload.offset+payload.size;for(let i=0;i<(4-end%4)%4;i++)stub[resourceStart+end+i]=Buffer.from('PAD')[i];}
const tail=Math.ceil(Math.max(...syntheticPayloads.map(p=>p.offset+p.size))/4)*4;
for(let i=tail;i<resourceSection.info.sizeOfRawData;i++)stub[resourceStart+i]=Buffer.from('PADDINGXXPADDING')[(i-tail)%16];
// UpdateResource also recalculates this header total from raw section sizes.
stub.writeUInt32LE(NtExecutable.from(template).getAllSections().filter(section=>section.info.characteristics&0x40).reduce((sum,section)=>sum+section.info.sizeOfRawData,0),stub.readUInt32LE(0x3c)+24+8);
const policy={assertEntry(){throw Error('PACKAGE_INPUT: unapproved synthetic resource');}};
const archiveCheck=()=>nupkgEntryPolicy(installedEntryPolicy(policy,[],{squirrel:true,squirrelPackage:true}));

test('stub is permitted only as exact root file in Squirrel package context',()=>{
  assert.doesNotThrow(()=>archiveCheck()({fileName:'lib/net45/muxcode_ExecutionStub.exe'}));
  for(const options of [{},{squirrel:true},{squirrelPackage:true}])
    assert.throws(()=>installedEntryPolicy(policy,[],options)({path:'muxcode_ExecutionStub.exe'}),/PACKAGE_INPUT/);
  for(const fileName of ['lib/net45/other_ExecutionStub.exe','lib/net45/MuxCode_ExecutionStub.exe','lib/net45/resources/muxcode_ExecutionStub.exe','lib/net45/muxcode_ExecutionStub.exe/','lib/muxcode_ExecutionStub.exe','muxcode_ExecutionStub.exe'])
    assert.throws(()=>archiveCheck()({fileName}),/PACKAGE_INPUT/,fileName);
  assert.throws(()=>archiveCheck()({fileName:'lib/net45/muxcode_ExecutionStub.exe',externalFileAttributes:0xa000<<16}),/symlink/);
  const check=archiveCheck();check({fileName:'lib/net45/muxcode_ExecutionStub.exe'});
  assert.throws(()=>check({fileName:'lib/net45/MUXCODE_ExecutionStub.exe'}),/duplicate/);
});
test('pinned template with copied synthetic app resources validates',()=>assert.equal(validateSquirrelStub(stub,template,app).status,'SQUIRREL_STUB_IDENTITY_PASS'));
for(const [name,offset] of [['executable code',1024],['entrypoint',template.readUInt32LE(0x3c)+24+16],['DOS header',2]])
  test('stub substitution rejected: '+name,()=>{const changed=Buffer.from(stub);changed[offset]^=1;assert.throws(()=>validateSquirrelStub(changed,template,app),/PACKAGE_INPUT/);});
test('stub substituted resource and template rejected',()=>{
  const changed=NtExecutable.from(stub),r=NtExecutableResource.from(changed);new Uint8Array(r.entries[0].bin)[0]^=1;r.outputResource(changed);
  assert.throws(()=>validateSquirrelStub(Buffer.from(changed.generate()),template,app),/PACKAGE_INPUT/);
  const bad=Buffer.from(template);bad[1024]^=1;assert.throws(()=>validateSquirrelStub(stub,bad,app),/template pin/);
  assert.throws(()=>validateSquirrelStub(Buffer.concat([stub,Buffer.from('overlay')]),template,app),/overlay/);
});

async function fixture(t,change=()=>{},changeLoose=()=>{},filename='test.nupkg') {
  const root=mkdtempSync(join(tmpdir(),'muxcode-nupkg-policy-'));
  t.after(()=>{assert(resolve(root).startsWith(resolve(tmpdir())+sep));assert(root.includes('muxcode-nupkg-policy-'));rmSync(root,{recursive:true,force:true});});
  const entries=[['muxcode.exe',app],['Squirrel.exe',Buffer.from(brandedUpdater)],['resources/app.asar',Buffer.from('SYNTHETIC-ASAR')],['ffmpeg.dll',Buffer.from('SYNTHETIC-DLL')]];
  changeLoose(entries);
  for(const [name,data]of entries){mkdirSync(join(root,name,'..'),{recursive:true});writeFileSync(join(root,name),data);}
  const zipEntries=entries.map(([name,data])=>['lib/net45/'+name,data]);zipEntries.push(['lib/net45/muxcode_ExecutionStub.exe',stub]);change(zipEntries);
  const localParts=[],centralParts=[];let offset=0;
  for(const [filename,data]of zipEntries){
    const name=Buffer.from(filename),crc=require('buffer-crc32').unsigned(data);
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt32LE(crc,16);central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(name.length,28);central.writeUInt32LE(offset,42);
    localParts.push(local,name,data);centralParts.push(central,name);offset+=local.length+name.length+data.length;
  }
  const central=Buffer.concat(centralParts),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(zipEntries.length,8);end.writeUInt16LE(zipEntries.length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
  const file=join(root,filename);writeFileSync(file,Buffer.concat([...localParts,central,end]));
  return (stage='release')=>validateNupkgPayload(root,file,entries.map(([path])=>({path,kind:'file'})),archiveCheck(),stage);
}
test('release policy requires the enrolled launcher even when the raw maker stub is otherwise correct',async t=>{
  const check=await fixture(t,undefined,undefined,'muse_code_desktop_windows-1.0.3-full.nupkg');
  assert.equal((await check('maker')).stubSeen,true);
  await assert.rejects(check(),/exact released Windows launcher/);
  await assert.rejects(check('unexpected'),/unexpected package stage/);
  assert.throws(()=>verifyProtectedLauncher(Buffer.alloc(340480)),/exact released Windows launcher/);
});
test('launcher continuity applies to future stable releases and preserves earlier maker validation',()=>{
  for(const version of ['1.0.3','1.0.10','1.1.0','2.0.0'])assert.ok(needsProtectedLauncher('muse_code_desktop_windows-'+version+'-full.nupkg'));
  for(const version of ['0.9.9','1.0.2','1.0.3-beta1'])assert.equal(needsProtectedLauncher('muse_code_desktop_windows-'+version+'-full.nupkg'),false);
});
test('stored ZIP stream verifies all exact bytes and generated stub',async t=>{const run=await fixture(t);assert.deepEqual(await run(),{status:'NUPKG_EXACT_PAYLOAD_PASS',payloadFiles:5,stubSeen:true});});
test('actual pinned icon-branded updater identity validates',()=>assert.equal(validateSquirrelUpdater(brandedUpdater,updaterInputs).status,'SQUIRREL_UPDATER_IDENTITY_PASS'));
test('Squirrel lowercase archive helper maps to the one exact audited loose helper',async t=>{const run=await fixture(t,entries=>{entries[1][0]='lib/net45/squirrel.exe';});assert.equal((await run()).payloadFiles,5);});
test('joint loose/archive updater substitution is refused',async t=>{const run=await fixture(t,()=>{},entries=>{entries[1][1][1024]^=1;});await assert.rejects(run,/updater code or branding identity/);});
for(const key of ['vendor','editor','icon'])test('updater provenance substitution refused: '+key,()=>{const bytes=Buffer.from(updaterInputs[key]);bytes[0]^=1;assert.throws(()=>validateSquirrelUpdater(brandedUpdater,{...updaterInputs,[key]:bytes}),/PACKAGE_INPUT/);});
test('updater version and appended-byte substitutions refused',()=>{assert.throws(()=>validateSquirrelUpdater(brandedUpdater,{...updaterInputs,version:'5.4.5'}),/PACKAGE_INPUT/);assert.throws(()=>validateSquirrelUpdater(Buffer.concat([brandedUpdater,Buffer.from('x')]),updaterInputs),/PACKAGE_INPUT/);});
const cases=[
  ['missing stub',entries=>entries.pop()],
  ['missing runtime',entries=>entries.splice(3,1)],
  ['executable substitution',entries=>{entries[0][1]=Buffer.from(entries[0][1]);entries[0][1][1024]^=1;}],
  ['runtime substitution',entries=>{entries[3][1]=Buffer.from('CHANGED!!-DLL');}],
  ['stub code substitution',entries=>{entries[4][1]=Buffer.from(stub);entries[4][1][1024]^=1;}],
  ['extra executable',entries=>entries.push(['lib/net45/other.exe',Buffer.from('extra')])],
  ['duplicate stub',entries=>entries.push(entries[4])],
  ['nested stub',entries=>{entries[4][0]='lib/net45/resources/muxcode_ExecutionStub.exe';}],
  ['updater content substitution',entries=>{entries[1][1]=Buffer.from(entries[1][1]);entries[1][1][1024]^=1;}],
  ['duplicate updater case alias',entries=>entries.push(['lib/net45/squirrel.exe',entries[1][1]])],
  ['unexpected updater case',entries=>{entries[1][0]='lib/net45/SQUIRREL.exe';}],
  ['nested updater alias',entries=>{entries[1][0]='lib/net45/resources/squirrel.exe';}],
  ['unrelated runtime case alias',entries=>{entries[3][0]='lib/net45/FFMPEG.dll';}],
];
for(const [name,change]of cases)test('archive rejects '+name,async t=>{const run=await fixture(t,change);await assert.rejects(run,/PACKAGE_INPUT/);});
test('archive stream rejects short, overlong and premature close',async()=>{
  await assert.rejects(readArchivedPayload(Readable.from([Buffer.from('a')]),2),/size mismatch/);
  await assert.rejects(readArchivedPayload(Readable.from([Buffer.from('abc')]),2),/size mismatch/);
  const stream=new Readable({read(){this.destroy();}});await assert.rejects(readArchivedPayload(stream,2),/closed before end/);
});
