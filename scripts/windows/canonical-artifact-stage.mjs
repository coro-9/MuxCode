// Evidence prototype: four artifact derivation only. Never launches a program.
// The coordinator must hold the one-heavy-operation resource gate for actual use.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { types } from 'node:util';
import { selectedSquirrelPackageName } from './squirrel-package-identity.mjs';
export { squirrelPackageName } from './squirrel-package-identity.mjs';
import { physical, canonicalName, inspectZip, verifyRange, canonicalizeZip, writeStoredZip, EPOCH } from './canonical-zip.mjs';
import { canonicalizeNupkg } from './canonical-nupkg.mjs';
import { rewriteSetup } from './setup-rewrite.mjs';
import { verifyCanonicalSetup } from './verify-canonical-setup.mjs';
import { validatePortablePayload } from './portable-payload.mjs';
import { validatePackagedInputs } from './validate-package-inputs.mjs';
const require = createRequire(import.meta.url);
const { verifySetupBinding } = require('./verify-setup-payload.cjs');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.resolve(HERE, '../..');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const validSha = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const need = (v, m) => { if (!v) throw Error('ARTIFACT_STAGE: ' + m); };
export const STAGE_POLICY = 'MUXCODE_FOUR_CANONICAL_ARTIFACTS_V1';
export const NAMES = Object.freeze({ setup:'MuxCode-Desktop-Windows-Setup-x64.exe', portable:'MuxCode-Desktop-Windows-Portable-x64.zip', nupkg:selectedSquirrelPackageName(), releases:'RELEASES' });
const STATIC = Object.freeze([
  { name:'Update.exe', path:path.join(SOURCE,'node_modules/electron-winstaller/vendor/Squirrel.exe'), size:1899520, sha256:'76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc' },
  { name:'setupIcon.ico', path:path.join(SOURCE,'apps/desktop/assets/icon.ico'), size:84321, sha256:'2f00bea3b009bb113fce60f2dab997c107dc5d5defd151b7046d67d62ade1bbc' },
  { name:'background.gif', path:path.join(SOURCE,'scripts/windows/assets/muxcode-loading.gif'), size:266798, sha256:'a12b67cd73467184d3ccfc473a5c476ac79e90251d7fa4d46a8e15d4c7922b47' },
]);
// Reviewed functional dependencies; own module is also recorded and held stable.
const REVIEWED = [
  ['canonical-zip.mjs','d26c91d5c0fd75b64de9780a3fe8b881499ab0a4184d37d6d3bccf1a4d28cae2'],
  ['canonical-nupkg.mjs','e32c33b7fb496c5d8510bf2a142dc56f51d49c3b6e40d0789226cb148768ae82'],
  ['protected-update-launcher.mjs','0a079d51138131830bb047e61442053f9cc0bb14ad5500878125c43002dd1385'],
  ['setup-rewrite.mjs','ab8c5a9016e3db1a02369a07ffb698d3bd2a0b4ab3089f7091479f3bf5f89857'],
  ['squirrel-package-identity.mjs','96c8e29819ef0f89095837048c51af8044df1e12db3da8990a133955f6db6506'],
  ['setup-version-resource.mjs','61e6b989ccbc15b1799471eb54a93eb98a7b61fd5747755eaabe7fd6cb5658d7'],
  ['setup-profile.json','c878a6dcc9a5ba8dbc4de7f82e8fc99f51cda6f64825a0f1f1649c166cb0fadd'],
  ['verify-canonical-setup.mjs','3dddaacc17912f0e069230072c1afe96928b1af06d80db7b559f16fb1105d476'],
  ['setup-resource.cjs','f293e8bcccd5ee6633897dd9e14c76682cf43f2182c3bec952d8b2e5acfd4bef'],
  ['verify-setup-payload.cjs','83b943fb33634394476ecbc1c036f90a6ba3231f2b056432b2e0cdd4786ce058'],
  ['portable-payload.mjs','30f04305e986ea3efc31a8ff3ab3139d568019dd994f3f992a6a23b2ddea555a'],
  [path.join(SOURCE,'scripts/windows/validate-package-inputs.mjs'),'c0864fc467a95008db9e07f0ae984a2345e4d43b1469ca5be50df28b876f05f6'],
  ['native-google-package.mjs','29062ea2cb49b1713abc4316f3e920c06088afcaf421472e66ec34688ff4f698'],
  [path.join(SOURCE,'scripts/windows/workspace-release-approval.mjs'),'3bc78b988e8e164b1cf2fad923a96861f3a4aadf0f7ae59f943f045220c971a5'],
  [path.join(SOURCE,'scripts/windows/package-input-policy.mjs'),'d8658d2ffeaa46419a575028cf6cfb2c0a25b4d6ec9b6cd0093aa9d83f6a8bf5'],
  [path.join(SOURCE,'scripts/windows/nupkg-payload.mjs'),'44676c5c6afe29b7438876a624ec882ea7146e5ac912f1a41624fa06ced179d7'],
  [path.join(SOURCE,'scripts/windows/squirrel-stub-policy.mjs'),'055decbff081c8814a6f9db990caf4fb20d1b86865a689ac9d140e38e8df8808'],
  [path.join(SOURCE,'scripts/windows/squirrel-updater-policy.mjs'),'fcc278122193a65262e924f788acf71c692fd1345df49f776127bb257af23d76'],
];
function record(value, keys, label) {
  need(value && typeof value === 'object' && !types.isProxy(value) && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype, label+' record');
  const ownKeys=Reflect.ownKeys(value);
  need(ownKeys.every(k=>typeof k==='string') && ownKeys.length===keys.length && ownKeys.every(k=>keys.includes(k)), label+' exact keys');
  const descriptors=Object.getOwnPropertyDescriptors(value),copy=Object.create(null);
  for(const key of keys){const d=descriptors[key];need(d && d.enumerable && 'value' in d,label+' enumerable data properties');copy[key]=d.value;}
  return copy;
}
function denseArray(value,label) {
  need(Array.isArray(value) && !types.isProxy(value) && Object.getPrototypeOf(value)===Array.prototype,label+' plain array');
  const descriptors=Object.getOwnPropertyDescriptors(value),length=descriptors.length;
  need(length && 'value' in length && !length.enumerable && Number.isSafeInteger(length.value) && length.value>0 && length.value<=100000,label+' bound');
  const keys=Reflect.ownKeys(value);need(keys.length===length.value+1 && keys.every(k=>typeof k==='string' && (k==='length'||/^(0|[1-9][0-9]*)$/.test(k)&&Number(k)<length.value)),label+' dense exact keys');
  const copy=[];for(let i=0;i<length.value;i++){const d=descriptors[String(i)];need(d && d.enumerable && 'value' in d,label+' enumerable data entries');copy.push(d.value);}return copy;
}
const within = (base, file) => { const r=path.relative(base,file);return r !== '' && !r.startsWith('..'+path.sep) && r !== '..' && !path.isAbsolute(r); };
function canonicalAbsolute(file) { need(typeof file==='string' && path.isAbsolute(file) && path.resolve(file)===file && /^[A-Za-z]:\\/.test(file) && !file.includes('\0'), 'canonical local absolute path'); }
export function validateSourceIdentity(identity) {
  identity=record(identity,['gitHead','workingTreeDirty','gitStatusSha256','sourceInputSha256','sourceFiles','scope','headAloneIdentifiesBuild'],'source identity');
  need(typeof identity.gitHead==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(identity.gitHead) && typeof identity.workingTreeDirty==='boolean' && identity.headAloneIdentifiesBuild===false && validSha(identity.gitStatusSha256) && validSha(identity.sourceInputSha256),'source identity fields');
  need(identity.scope==='Declared first-party build inputs; excludes generated outputs and private state. Not final publication selection.','source scope');
  const sourceFiles=[],seen=new Set(); for(const input of denseArray(identity.sourceFiles,'source inventory')) {
    const row=record(input,['path','sha256'],'source row');need(typeof row.path==='string' && canonicalName(row.path)===row.path && !row.path.endsWith('/') && validSha(row.sha256),'source row values');
    const key=row.path.toLowerCase();need(!seen.has(key),'source duplicate/alias');seen.add(key);
    sourceFiles.push({path:row.path,sha256:row.sha256});
  }
  const sorted=[...sourceFiles].sort((a,b)=>a.path.localeCompare(b.path,'en'));
  need(JSON.stringify(sorted)===JSON.stringify(sourceFiles) && sha(JSON.stringify(sorted))===identity.sourceInputSha256,'source inventory digest/order');
  return {gitHead:identity.gitHead,workingTreeDirty:identity.workingTreeDirty,gitStatusSha256:identity.gitStatusSha256,sourceInputSha256:identity.sourceInputSha256,sourceFiles,scope:identity.scope,headAloneIdentifiesBuild:false};
}
export function validateStageRequest(request) {
  request=record(request,['appDir','raw','outputDir','evidenceDir','sourceIdentity'],'stage request');
  const rawInput=record(request.raw,Object.keys(NAMES),'raw artifacts'),raw={};
  for(const key of ['appDir','outputDir','evidenceDir']) canonicalAbsolute(request[key]);
  const packageRun=path.dirname(request.appDir);
  need(path.dirname(packageRun)===path.join(SOURCE,'apps/desktop/out')&&/^muxcode-[a-f0-9]{32}$/.test(path.basename(packageRun))&&path.basename(request.appDir)==='MuxCode-win32-x64','official current package-run app scope');
  need(request.outputDir===path.join(packageRun,'canonical')&&request.evidenceDir===path.join(packageRun,'evidence'),'official sibling canonical/evidence scope');
  const roots=[request.appDir,request.outputDir,request.evidenceDir];
  for(let i=0;i<roots.length;i++)for(let j=i+1;j<roots.length;j++)need(roots[i].toLowerCase()!==roots[j].toLowerCase()&&!within(roots[i],roots[j])&&!within(roots[j],roots[i]),'separate app/output/evidence roots');
  const seen=new Set();for(const key of Object.keys(NAMES)) {
    const pin=record(rawInput[key],['path','size','sha256'],'raw pin');canonicalAbsolute(pin.path);
    need(within(path.join(packageRun,'make'),pin.path) && !within(request.outputDir,pin.path)&&!within(request.evidenceDir,pin.path)&&!within(request.appDir,pin.path),'raw artifact scope');
    need(validSha(pin.sha256)&&Number.isSafeInteger(pin.size)&&pin.size>0&&pin.size<2**31,'raw pin values');
    need(key==='portable' ? /\.zip$/.test(path.basename(pin.path)) : path.basename(pin.path)===NAMES[key],'raw selected filename');
    need(!seen.has(pin.path.toLowerCase()),'raw artifact alias');seen.add(pin.path.toLowerCase());
    raw[key]={path:pin.path,size:pin.size,sha256:pin.sha256};
  }
  return {appDir:request.appDir,raw,outputDir:request.outputDir,evidenceDir:request.evidenceDir,sourceIdentity:validateSourceIdentity(request.sourceIdentity)};
}
function snapshot(file,kind='file') { return {file,kind,pins:physical(file,kind)}; }
function unchanged(pin) { need(JSON.stringify(physical(pin.file,pin.kind))===JSON.stringify(pin.pins),'original input identity changed'); }
export async function hashPhysical(file, algorithms=['sha256']) {
  const pin=snapshot(file), hashes=algorithms.map(a=>crypto.createHash(a)),fd=fs.openSync(file,'r');let size=0;
  try {
    const opened=fs.fstatSync(fd);
    need([opened.dev,opened.ino,opened.mode,opened.size,opened.mtimeMs,opened.ctimeMs,opened.nlink].join(':')===pin.pins[0][1],'opened file identity');
    for await(const b of fs.createReadStream(file,{fd,autoClose:false,highWaterMark:262144})){size+=b.length;hashes.forEach(h=>h.update(b));}
    unchanged(pin);need(size===fs.fstatSync(fd).size,'hash size');
    return {file,size,...Object.fromEntries(algorithms.map((a,i)=>[a,hashes[i].digest('hex')]))};
  } finally {fs.closeSync(fd);}
}
export function writeEvidenceJson(file,data) {
  canonicalAbsolute(file);physical(path.dirname(file),'directory');
  const bytes=Buffer.from(JSON.stringify(data,null,2)+'\n'),expected=sha(bytes);
  need(bytes.length>0&&bytes.length<=64*1024**2,'receipt byte bound');
  const fd=fs.openSync(file,'wx+'),opened=fs.fstatSync(fd);
  try {
    need(opened.isFile()&&opened.nlink===1,'created receipt identity');
    fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);
    const pin=snapshot(file),written=fs.fstatSync(fd),atPath=fs.lstatSync(file);
    need(written.dev===opened.dev&&written.ino===opened.ino&&written.nlink===1&&written.size===bytes.length&&atPath.dev===opened.dev&&atPath.ino===opened.ino,'receipt replaced or linked while writing');
    const h=crypto.createHash('sha256'),chunk=Buffer.alloc(262144);let at=0;
    while(at<bytes.length){const count=Math.min(chunk.length,bytes.length-at);need(fs.readSync(fd,chunk,0,count,at)===count,'short receipt readback');h.update(chunk.subarray(0,count));at+=count;}
    need(h.digest('hex')===expected,'receipt readback content changed');unchanged(pin);
    return {file,size:bytes.length,sha256:expected,pin};
  } finally {fs.closeSync(fd);}
}
export function releaseBytes(info) {
  need(info && typeof info.sha1==='string' && /^[a-f0-9]{40}$/.test(info.sha1) && Number.isSafeInteger(info.size) && info.size>0 && info.size<2**31,'derived NUPKG release fields');
  return Buffer.from('\ufeff'+info.sha1.toUpperCase()+' '+NAMES.nupkg+' '+info.size,'utf8');
}
function treeSnapshot(root) {
  const rows=[];let count=0;
  function visit(file,rel='') {need(++count<=100000,'loose tree count');const s=fs.lstatSync(file),kind=s.isDirectory()?'directory':'file',p=snapshot(file,kind);rows.push({rel,kind,pins:p.pins,stat:[s.dev,s.ino,s.mode,s.size,s.mtimeMs,s.ctimeMs,s.nlink]});if(kind==='directory')for(const name of fs.readdirSync(file).sort())visit(path.join(file,name),rel?rel+'/'+name:name);}
  visit(root);return rows;
}
export function portableExpectedFromGate(gate) {
  need(gate?.status==='PORTABLE_EXACT_LOOSE_PAYLOAD_PASS' && Array.isArray(gate.inventory) && Array.isArray(gate.entries),'earned portable gate required');
  need(gate.inventory.length>0&&gate.inventory.length<=100000&&gate.entries.length>0&&gate.entries.length<=gate.inventory.length,'portable inventory bound');
  const inventory=new Map(),folded=new Set(),covered=new Set(),seen=new Set(),emptySha=sha(Buffer.alloc(0));
  for(const row of gate.inventory){
    need(row&&typeof row.path==='string'&&canonicalName(row.path)===row.path&&!row.path.endsWith('/')&&['file','directory'].includes(row.kind),'portable inventory path/kind');
    need(!folded.has(row.path.toLowerCase()),'portable inventory duplicate/alias');folded.add(row.path.toLowerCase());
    need(row.kind==='directory'||Number.isSafeInteger(row.bytes)&&row.bytes>=0&&validSha(row.sha256),'portable inventory file pin');inventory.set(row.path,row);
  }
  const expected=[];
  // ZIPs may omit nonempty directory entries. Preserve the actual verified
  // entry inventory; do not invent explicit members for implicit ancestors.
  for(const row of gate.entries){
    const pin=inventory.get(row.path);need(pin&&row.kind===pin.kind&&!seen.has(row.path.toLowerCase()),'portable extra/duplicate/wrong-case entry');
    const size=pin.kind==='directory'?0:pin.bytes,digest=pin.kind==='directory'?emptySha:pin.sha256;
    need(row.bytes===size&&row.sha256===digest,'portable entry differs from loose pin');seen.add(row.path.toLowerCase());covered.add(row.path);
    for(let i=row.path.lastIndexOf('/');i>0;i=row.path.lastIndexOf('/',i-1)){const parent=row.path.slice(0,i);need(inventory.get(parent)?.kind==='directory','portable missing/non-directory ancestor');covered.add(parent);}
    expected.push({name:row.path+(pin.kind==='directory'?'/':''),size,sha256:digest});
  }
  need(covered.size===inventory.size&&[...inventory.keys()].every(p=>covered.has(p)),'portable missing file or empty directory');
  return expected;
}
// A fresh inventory reader, not a package qualification API. The stage invokes
// it only after the separate full NUPKG policy and loose portable equality pass.
export async function readNupkgExpected(input, looseInventory) {
  const loose=new Map(looseInventory.filter(e=>e.kind==='file').map(e=>[e.path,{size:e.bytes,sha256:e.sha256}]));
  need(loose.size>0,'fresh loose file inventory required');const remaining=new Set(loose.keys()),entries=[];let coreProperties,relationships=0,stubs=0;
  for(const e of inspectZip(input).entries) {
    const value=await verifyRange(e);
    if(/^package\/services\/metadata\/core-properties\/[a-f0-9]{32}\.psmdcp$/.test(e.name)){need(!coreProperties,'duplicate core properties');coreProperties={size:e.size,sha256:value.sha256};continue;}
    if(e.name==='_rels/.rels'){relationships++;continue;}
    if(e.name.startsWith('lib/net45/') && !e.name.endsWith('/')) {
      let rel=e.name.slice('lib/net45/'.length);
      if(rel==='muxcode_ExecutionStub.exe'){stubs++;}
      else {if(rel==='squirrel.exe')rel='Squirrel.exe';const pin=loose.get(rel);need(pin && remaining.has(rel) && pin.size===e.size && pin.sha256===value.sha256,'NUPKG differs from fresh loose inventory');remaining.delete(rel);}
    }
    entries.push({name:e.name,size:e.size,sha256:value.sha256});
  }
  need(coreProperties && relationships===1 && stubs===1 && remaining.size===0,'complete NUPKG/loose/core inventory');
  return {coreProperties,entries};
}
async function toolsSnapshot() {
  const rows=[];for(const [rel,expected] of [...REVIEWED,['canonical-artifact-stage.mjs',null]]) {
    const file=path.resolve(HERE,rel), pin=snapshot(file), info=await hashPhysical(file);
    need(!expected||info.sha256===expected,'reviewed helper hash differs: '+path.basename(file));rows.push({...info,pin});
  }return rows;
}
async function policyInputsSnapshot() {
  // These are current validator inputs, not a historical build identity claim.
  const files=['package.json','package-lock.json','apps/desktop/package.json','apps/desktop/dist/renderer-chunks.json','apps/desktop/assets/runtime/manifest.json','apps/desktop/assets/runtime/copilot-sdk-manifest.json','apps/desktop/assets/runtime/process-owner-manifest.json','apps/desktop/assets/runtime/powershell-bundled-manifest.json','apps/desktop/src/main/muxboost/pins.ts','apps/desktop/src/main/plugins/desktop-native-approval.ts'];
  const manifests=[];let count=0;
  function visit(dir){physical(dir,'directory');for(const name of fs.readdirSync(dir)){need(++count<=100000,'generated policy inventory bound');const file=path.join(dir,name),s=fs.lstatSync(file);need(!s.isSymbolicLink(),'generated policy link');if(s.isDirectory())visit(file);else if(name==='manifest.json')manifests.push(file);}}
  visit(path.join(SOURCE,'apps/desktop/muxboost-assets'));
  const rows=[];for(const file of [...files.map(f=>path.join(SOURCE,f)),...manifests]){const pin=snapshot(file);need(fs.statSync(file).size<=16*1024**2,'policy input bound');rows.push({...await hashPhysical(file),pin});}return rows;
}
export async function canonicalArtifactStage(untrusted) {
  const request=validateStageRequest(untrusted),startedAt=new Date().toISOString();
  physical(request.appDir,'directory');physical(path.dirname(request.outputDir),'directory');physical(path.dirname(request.evidenceDir),'directory');
  need(!fs.existsSync(request.outputDir)&&!fs.existsSync(request.evidenceDir),'fresh output and evidence directories required');
  const tools=await toolsSnapshot(),policyInputs=await policyInputsSnapshot(),rawPins=Object.fromEntries(Object.entries(request.raw).map(([key,v])=>[key,snapshot(v.path)]));
  const looseBefore=treeSnapshot(request.appDir),supplierPins=STATIC.map(v=>snapshot(v.path));
  fs.mkdirSync(request.evidenceDir);const evidencePin=snapshot(request.evidenceDir,'directory');
  const receipt={schema:1,policy:STAGE_POLICY,epoch:EPOCH,startedAt,sourceIdentity:request.sourceIdentity,sourceBindingScope:'Supplied official capture validated structurally and by inventory digest. This stage does not prove build causality or publication/native/installed qualification.',request,tools:tools.map(({pin,...r})=>r),currentValidatorInputs:policyInputs.map(({pin,...r})=>r),status:'IN_PROGRESS'};
  const save=(name,data)=>{unchanged(evidencePin);return writeEvidenceJson(path.join(request.evidenceDir,name),data);};
  try {
    receipt.raw={};for(const [key,expected] of Object.entries(request.raw)) {const actual=await hashPhysical(expected.path);need(actual.size===expected.size&&actual.sha256===expected.sha256,'raw artifact supplied pin mismatch');receipt.raw[key]=actual;}
    receipt.rawPackageGate=await validatePackagedInputs(request.appDir,request.raw.nupkg.path,'maker');
    const portableBefore=await validatePortablePayload(request.appDir,request.raw.portable.path);save('RAW_PORTABLE_GATE.json',portableBefore);
    receipt.rawSetupGate=await verifySetupBinding({setup:request.raw.setup.path,nupkg:request.raw.nupkg.path,releases:request.raw.releases.path});
    const nupkgExpected=await readNupkgExpected(request.raw.nupkg.path,portableBefore.inventory),portableExpected=portableExpectedFromGate(portableBefore);
    save('FRESH_EXPECTED_INVENTORIES.json',{nupkg:nupkgExpected,portable:portableExpected});
    need(JSON.stringify(treeSnapshot(request.appDir))===JSON.stringify(looseBefore),'loose app changed before derivation');Object.values(rawPins).forEach(unchanged);
    fs.mkdirSync(request.outputDir);const outputPin=snapshot(request.outputDir,'directory');
    const files=Object.fromEntries(Object.entries(NAMES).map(([key,name])=>[key,path.join(request.outputDir,name)]));
    receipt.nupkg=await canonicalizeNupkg({input:request.raw.nupkg.path,output:files.nupkg,expected:nupkgExpected});
    const nupkgInfo=await hashPhysical(files.nupkg,['sha256','sha1']);fs.writeFileSync(files.releases,releaseBytes(nupkgInfo),{flag:'wx'});
    const releasesInfo=await hashPhysical(files.releases);
    receipt.portable=await canonicalizeZip({input:request.raw.portable.path,output:files.portable,expected:portableExpected});
    const archive=path.join(request.evidenceDir,'canonical-setup-data.zip');
    receipt.setupArchive=await writeStoredZip({entries:[...STATIC,{name:NAMES.nupkg,path:files.nupkg,size:nupkgInfo.size,sha256:nupkgInfo.sha256},{name:NAMES.releases,path:files.releases,size:releasesInfo.size,sha256:releasesInfo.sha256}],output:archive,epoch:EPOCH});
    receipt.setupRewrite=rewriteSetup({source:request.raw.setup.path,sourceSha256:request.raw.setup.sha256,archive,nupkg:files.nupkg,releases:files.releases,output:files.setup});
    const finalPins=Object.fromEntries(Object.entries(files).map(([key,file])=>[key,snapshot(file)]));
    receipt.finalPackageGate=await validatePackagedInputs(request.appDir,files.nupkg);
    const portableAfter=await validatePortablePayload(request.appDir,files.portable);save('FINAL_PORTABLE_GATE.json',portableAfter);
    need(JSON.stringify(portableAfter.inventory)===JSON.stringify(portableBefore.inventory),'final loose payload inventory changed');
    receipt.finalSetupGate=verifyCanonicalSetup({setup:files.setup,nupkg:files.nupkg,releases:files.releases});
    receipt.final={};for(const [key,file] of Object.entries(files))receipt.final[key]=await hashPhysical(file);
    need(receipt.final.nupkg.sha256===receipt.nupkg.sha256&&receipt.final.portable.sha256===receipt.portable.sha256&&receipt.final.setup.sha256===receipt.setupRewrite.output.sha256&&receipt.final.releases.sha256===releasesInfo.sha256,'final artifact readback differs from derivation');
    need(JSON.stringify(fs.readdirSync(request.outputDir).sort())===JSON.stringify(Object.values(NAMES).sort()),'exact four artifact output inventory');
    for(const [key,pin] of Object.entries(rawPins)){unchanged(pin);const now=await hashPhysical(pin.file);need(now.sha256===receipt.raw[key].sha256&&now.size===receipt.raw[key].size,'raw artifact mutated');}
    need(JSON.stringify(treeSnapshot(request.appDir))===JSON.stringify(looseBefore),'original loose tree changed');
    tools.forEach(r=>unchanged(r.pin));policyInputs.forEach(r=>unchanged(r.pin));supplierPins.forEach(unchanged);Object.values(rawPins).forEach(unchanged);Object.values(finalPins).forEach(unchanged);unchanged(outputPin);unchanged(evidencePin);
    receipt.status='FOUR_CANONICAL_ARTIFACTS_AND_PAYLOAD_GATES_PASS';receipt.finishedAt=new Date().toISOString();receipt.rawPreserved=true;receipt.installerExecuted=false;
    receipt.limits=['Actual execution times are external evidence only. ZIP epoch is not a build/release date.','Four artifacts only; stable manifest, SBOM and checksum delivery require separate official integration and second full pipeline byte comparison.','No signing, installation, publication, native mapping, or provider qualification is performed.'];
    const receiptSeal=save('ARTIFACT_STAGE_RECEIPT.json',receipt);
    const receiptReadback=await hashPhysical(receiptSeal.file);
    need(receiptReadback.size===receiptSeal.size&&receiptReadback.sha256===receiptSeal.sha256,'published receipt differs');
    // A receipt write is observable I/O. Recheck all earned identities after it;
    // perform no write after this final acceptance boundary.
    need(JSON.stringify(fs.readdirSync(request.outputDir).sort())===JSON.stringify(Object.values(NAMES).sort()),'post-receipt output inventory changed');
    need(JSON.stringify(treeSnapshot(request.appDir))===JSON.stringify(looseBefore),'post-receipt loose tree changed');
    tools.forEach(r=>unchanged(r.pin));policyInputs.forEach(r=>unchanged(r.pin));supplierPins.forEach(unchanged);Object.values(rawPins).forEach(unchanged);Object.values(finalPins).forEach(unchanged);unchanged(outputPin);unchanged(evidencePin);unchanged(receiptSeal.pin);
    return {...receipt,verifiedReceipt:{file:receiptSeal.file,size:receiptSeal.size,sha256:receiptSeal.sha256}};
  } catch(error) {
    receipt.status='FAILED_NO_CANONICAL_ACCEPTANCE';receipt.finishedAt=new Date().toISOString();receipt.error=String(error?.message??error).slice(0,4096);
    // Retain fresh partial artifacts for diagnosis; never remove or overwrite raw.
    try{save('ARTIFACT_STAGE_FAILURE.json',receipt);}catch{}
    throw error;
  }
}
// The sole artifact-stage CLI is called by official package.ps1 after raw make.
// It consumes one physical bounded JSON request at the exact current-run path.
export function readOfficialStageRequest(file) {
  canonicalAbsolute(file);
  const packageRun=path.dirname(file);
  need(path.basename(file)==='canonical-artifact-request.json'&&path.dirname(packageRun)===path.join(SOURCE,'apps/desktop/out')&&/^muxcode-[a-f0-9]{32}$/.test(path.basename(packageRun)),'official request path');
  const pin=snapshot(file),stat=fs.lstatSync(file);
  need(stat.size>0&&stat.size<=4*1024**2,'official request byte bound');
  const bytes=Buffer.alloc(stat.size),fd=fs.openSync(file,'r');let at=0;
  try {
    const opened=fs.fstatSync(fd);
    need([opened.dev,opened.ino,opened.mode,opened.size,opened.mtimeMs,opened.ctimeMs,opened.nlink].join(':')===pin.pins[0][1],'official request open identity');
    while(at<bytes.length){const n=Math.min(262144,bytes.length-at);need(fs.readSync(fd,bytes,at,n,at)===n,'short official request read');at+=n;}
    need(fs.readSync(fd,Buffer.alloc(1),0,1,at)===0,'official request grew');unchanged(pin);
  } finally {fs.closeSync(fd);}
  let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Error('ARTIFACT_STAGE: official request UTF8');}
  if(text.startsWith('\ufeff'))text=text.slice(1); // One explicit PS5.1 UTF-8 BOM only.
  const request=validateStageRequest(JSON.parse(text));
  need(path.dirname(request.appDir)===packageRun,'request belongs to another package run');
  return {request,pin,size:bytes.length,sha256:sha(bytes)};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    need(process.argv.length===3,'usage: canonical-artifact-stage.mjs <current-run canonical-artifact-request.json>');
    const input=readOfficialStageRequest(process.argv[2]);
    const result=await canonicalArtifactStage(input.request);
    unchanged(input.pin);const requestReadback=await hashPhysical(input.pin.file);
    need(requestReadback.size===input.size&&requestReadback.sha256===input.sha256,'official request changed during stage');
    console.log(JSON.stringify({status:result.status,verifiedReceipt:result.verifiedReceipt,final:result.final,requestSha256:input.sha256}));
  } catch(error) {console.error(error?.message??String(error));process.exitCode=1;}
}
