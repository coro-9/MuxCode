// Shared post-assembly input policy. Called only by the existing packaging flow.
// Tests exercise exported functions with path/header fixtures, without assembly.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalPath, checkedPath, loadPackagePolicy, walkChecked, resourceEntryWithContent, validateResourceInputs, PROVIDER_DELIVERY_PATH, MAX_DELIVERY_BYTES } from './package-input-policy.mjs';
import { validateNupkgPayload } from './nupkg-payload.mjs';
import { requireWorkspaceReleaseApproval } from './workspace-release-approval.mjs';
import { validateDesktopMember } from './native-google-package.mjs';
import { desktopParameterApproval, googleProductionClient } from '../../apps/desktop/src/main/plugins/desktop-native-approval.ts';
const require=createRequire(import.meta.url);

export function archiveEntries(header) {
  const entries=[];
  function walk(files,prefix='') {
    if(!files || typeof files!=='object' || Array.isArray(files)) throw Error('PACKAGE_INPUT: invalid ASAR header');
    for(const [name,value] of Object.entries(files)) {
      if(!name || /[\\/]/.test(name) || !value || typeof value!=='object') throw Error('PACKAGE_INPUT: invalid ASAR entry');
      const path=canonicalPath(prefix+name);
      if('link' in value) throw Error('PACKAGE_INPUT: ASAR link refused: '+path);
      const kind='files' in value?'directory':'file';
      entries.push({path,kind,unpacked:value.unpacked===true});
      if(kind==='directory') walk(value.files,path+'/');
    }
  }
  walk(header.files);return entries;
}

const electronFiles=new Set(['muxcode.exe','LICENSE','LICENSES.chromium.html','version','chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','ffmpeg.dll','icudtl.dat','libEGL.dll','libGLESv2.dll','resources.pak','snapshot_blob.bin','v8_context_snapshot.bin','vk_swiftshader_icd.json','vk_swiftshader.dll','vulkan-1.dll']);
const electron45WindowsFiles = new Map([
  ['dxcompiler.dll', { bytes: 25779712, sha256: 'ac012af6cbbf2865ecb709bf5923b8d30df719b4aba63ba649ff62d1ab954768' }],
  ['electron_wer.dll', { bytes: 425472, sha256: '00a8b704bb2c8460400b25cc21929648744b29300a83b60c6069668e18773ed1' }],
]);
export function installedEntryPolicy(policy, unpacked=[], { squirrel=false, squirrelPackage=false, executableName='muxcode.exe' }={}) {
  if (executableName !== 'muxcode.exe') throw Error('PACKAGE_INPUT: unexpected product executable identity');
  const executionStub = executableName.slice(0,-4) + '_ExecutionStub.exe';
  const unpackedFiles=new Set(unpacked),unpackedDirs=new Set();
  for(const p of unpacked) for(let i=p.lastIndexOf('/');i>0;i=p.lastIndexOf('/',i-1))unpackedDirs.add(p.slice(0,i));
  return entry=>{
    const p=canonicalPath(entry.path),kind=entry.kind??'file';
    if(!['file','directory'].includes(kind))throw Error('PACKAGE_INPUT: installed link/special file refused');
    if(kind==='file'&&(electronFiles.has(p)||electron45WindowsFiles.has(p)||(squirrel&&['Squirrel.exe','squirrel.exe'].includes(p))))return;
    if(kind==='file'&&squirrel&&squirrelPackage&&p===executionStub)return;
    if(kind==='directory'&&['locales','resources'].includes(p))return;
    if(kind==='file'&&/^locales\/[a-z]{2,3}(?:-[A-Za-z0-9]+)*\.pak$/.test(p))return;
    if(kind==='file'&&p==='resources/app.asar')return;
    if(p==='resources/app.asar.unpacked'&&kind==='directory')return;
    if(p.startsWith('resources/app.asar.unpacked/')) {
      const rel=p.slice('resources/app.asar.unpacked/'.length);
      policy.assertEntry({path:rel,kind});
      if((kind==='file'?unpackedFiles:unpackedDirs).has(rel))return;
      throw Error('PACKAGE_INPUT: undeclared ASAR-unpacked entry: '+rel);
    }
    if(p.startsWith('resources/'))return policy.assertEntry({path:p.slice(10),kind,content:entry.content},'resources');
    throw Error('PACKAGE_INPUT: unapproved installed app entry: '+p);
  };
}

export function nupkgEntryPolicy(check) {
  const seen=new Set();
  return entry=>{
    const directory=entry.fileName.endsWith('/');
    const p=canonicalPath(directory?entry.fileName.slice(0,-1):entry.fileName);
    if(((entry.externalFileAttributes>>>16)&0xf000)===0xa000)throw Error('PACKAGE_INPUT: nupkg symlink refused');
    if(seen.has(p.toLowerCase()))throw Error('PACKAGE_INPUT: nupkg duplicate/case alias');seen.add(p.toLowerCase());
    if(p.startsWith('lib/net45/')) check({path:p.slice(10),kind:directory?'directory':'file',content:entry.content});
    else {
      const folder=directory&&['lib','lib/net45','_rels','package','package/services','package/services/metadata','package/services/metadata/core-properties'].includes(p);
      const file=!directory&&(p==='[Content_Types].xml'||p==='_rels/.rels'||p==='muse_code_desktop_windows.nuspec'||/^package\/services\/metadata\/core-properties\/[a-fA-F0-9]+\.psmdcp$/.test(p));
      if(!folder&&!file)throw Error('PACKAGE_INPUT: unapproved nupkg wrapper entry');
    }
    return p;
  };
}
export async function boundedDeliveryContent(stream, declaredSize) {
  if(!Number.isSafeInteger(declaredSize) || declaredSize<1 || declaredSize>MAX_DELIVERY_BYTES)
    throw Error('PACKAGE_INPUT: invalid/oversized archived provider delivery metadata');
  // yauzl 2/fd-slicer stored entries finish with `end` but do not implement
  // modern async-iterator close semantics. Match the documented stream events
  // while retaining exact size bounds and rejecting a premature close.
  return new Promise((accept,reject)=>{
    const chunks=[];let size=0,settled=false;
    const finish=(error)=>{
      if(settled)return;settled=true;
      stream.removeListener('data',data);stream.removeListener('end',end);
      stream.removeListener('error',fail);stream.removeListener('close',close);
      if(error){stream.destroy();reject(error);}else accept(Buffer.concat(chunks));
    };
    const fail=error=>finish(error);
    const close=()=>fail(Error('PACKAGE_INPUT: archived delivery metadata closed before end'));
    const end=()=>finish(size===declaredSize?null:Error('PACKAGE_INPUT: archived delivery metadata size mismatch'));
    const data=chunk=>{
      size+=chunk.length;
      if(size>declaredSize){fail(Error('PACKAGE_INPUT: archived delivery metadata size mismatch'));return;}
      chunks.push(chunk);
    };
    stream.on('error',fail);stream.once('end',end);stream.once('close',close);
    if(stream.destroyed){close();return;}
    stream.on('data',data);
  });
}
export async function validatePackagedInputs(appDir,nupkg='',stage='release') {
  const asar=require('@electron/asar'),archive=checkedPath(appDir,'resources/app.asar');
  const entries=archiveEntries(asar.getRawHeader(archive).header);
  // Validate all structural paths/links before extracting the one small manifest.
  const chunksEntry=entries.find(e=>e.path==='dist/renderer-chunks.json'&&e.kind==='file');
  if(!chunksEntry||asar.statFile(archive,'dist/renderer-chunks.json',false).size>65536)throw Error('PACKAGE_INPUT: renderer manifest missing/oversized');
  const chunks=JSON.parse(asar.extractFile(archive,'dist/renderer-chunks.json',false).toString('utf8'));
  const policy=loadPackagePolicy({chunks});
  const standard=await validateDesktopMember(asar,archive,entries,desktopParameterApproval,googleProductionClient);
  policy.assertEntries(standard);
  await requireWorkspaceReleaseApproval(archive,require('../../apps/desktop/package.json').version);
  for(const name of ['LICENSE.md','NOTICE.md','source-provenance.json'])
    if(!entries.some(e=>e.kind==='file'&&e.path==='assets/legal/elkjs/'+name))throw Error('PACKAGE_INPUT: required elkjs notice missing');
  for(const name of ['LICENSE','LICENSE-MIT-HISTORICAL','NOTICE','TRADEMARKS.md','THIRD_PARTY_NOTICES.md'])
    if(!entries.some(e=>e.kind==='file'&&e.path==='assets/legal/muxcode/'+name))throw Error('PACKAGE_INPUT: required MuxCode notice missing: '+name);
  for(const [name, expected] of electron45WindowsFiles) {
    const file=checkedPath(appDir,name);
    if(statSync(file).size!==expected.bytes||createHash('sha256').update(readFileSync(file)).digest('hex')!==expected.sha256)
      throw Error('PACKAGE_INPUT: Electron 45.3.4 Windows runtime file differs: '+name);
  }
  const unpacked=entries.filter(e=>e.kind==='file'&&e.unpacked).map(e=>e.path);
  validateResourceInputs(checkedPath(appDir,'resources'),policy);
  const check=installedEntryPolicy(policy,unpacked,{squirrel:!!nupkg}),loose=[];
  walkChecked(appDir,e=>{check(resourceEntryWithContent(appDir,e,'resources/'));loose.push(e);});
  const seen=new Set();for(const e of loose){const k=e.path.toLowerCase();if(seen.has(k))throw Error('PACKAGE_INPUT: installed case alias');seen.add(k);}
  if(nupkg) {
    const archiveCheck=installedEntryPolicy(policy,unpacked,{squirrel:true,squirrelPackage:true});
    await validateNupkgPayload(appDir,nupkg,loose,nupkgEntryPolicy(archiveCheck),stage);
  }
  return {status:'PACKAGE_INPUT_POLICY_PASS',asarEntries:entries.length,looseEntries:loose.length,rightsAndInstalledAcceptance:'NOT_ATTESTED'};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {if(!process.argv[2])throw Error('Expected packaged app directory');console.log(JSON.stringify(await validatePackagedInputs(process.argv[2],process.argv[3],process.argv[4])));}
  catch(e){console.error(e.message);process.exitCode=1;}
}
