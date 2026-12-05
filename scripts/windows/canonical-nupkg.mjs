// Evidence prototype. Preserve exact nuspec/lib/core-property bytes and compressed ranges.
import {createHash} from 'node:crypto';
import {inspectZip,verifyRange,writeCanonicalZip,canonicalName} from './canonical-zip.mjs';
import { launcherMember, needsProtectedLauncher, readProtectedLauncher } from './protected-update-launcher.mjs';
export const NUPKG_POLICY='muxcode-canonical-nupkg-opc-v1';
const assert=(v,m)=>{if(!v)throw Error('CANONICAL_NUPKG: '+m);};
const hash=b=>createHash('sha256').update(b).digest('hex');
const validSha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const corePrefix='package/services/metadata/core-properties/';
const manifest='muse_code_desktop_windows.nuspec';
const ns='http://schemas.openxmlformats.org/package/2006/relationships';
function validateContentTypes(bytes,pins){
 let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Error('CANONICAL_NUPKG: content types UTF8');}
 const start='\uFEFF<?xml version="1.0" encoding="utf-8"?>\r\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\r\n',end='\r\n</Types>';
 assert(text.startsWith(start)&&text.endsWith(end),'unrecognized Content_Types template');const defaults=new Map(),overrides=new Set();
 for(const line of text.slice(start.length,-end.length).split('\r\n')){
  const d=/^  <Default Extension="([A-Za-z0-9-]{1,64})" ContentType="([A-Za-z0-9+./-]{1,128})" \/>$/.exec(line);
  if(d){const ext=d[1].toLowerCase(),type=d[2];assert(!defaults.has(ext),'duplicate content-type extension');assert(type===(ext==='psmdcp'?'application/vnd.openxmlformats-package.core-properties+xml':ext==='rels'?'application/vnd.openxmlformats-package.relationships+xml':ext==='shasum'?'text/plain':'application/octet'),'unsupported content-type mapping');defaults.set(ext,type);continue;}
  const o=/^  <Override PartName="\/([^"<>]+)" ContentType="application\/octet" \/>$/.exec(line);assert(o,'unrecognized content-type row');const name=o[1];assert(canonicalName(name)===name&&!name.endsWith('/')&&!name.toLowerCase().startsWith(corePrefix)&&pins.has(name)&&!overrides.has(name.toLowerCase()),'unsupported core-part/unknown/duplicate Override');overrides.add(name.toLowerCase());
 }
 assert(defaults.get('psmdcp')==='application/vnd.openxmlformats-package.core-properties+xml'&&defaults.get('rels')==='application/vnd.openxmlformats-package.relationships+xml'&&defaults.get('nuspec')==='application/octet','required observed default mappings missing');
}
function rels(core,manifestId,coreId){return '\uFEFF<?xml version="1.0" encoding="utf-8"?><Relationships xmlns="'+ns+'"><Relationship Type="http://schemas.microsoft.com/packaging/2010/07/manifest" Target="/'+manifest+'" Id="'+manifestId+'" /><Relationship Type="'+ns+'/metadata/core-properties" Target="/'+core+'" Id="'+coreId+'" /></Relationships>';}
const range=(e,v,name=e.name)=>({name,source:e.source,pins:e.pins,offset:e.offset,size:e.size,compressedSize:e.compressedSize,method:e.method,crc32:e.crc32,sha256:v.sha256,compressedSha256:v.compressedSha256});
export async function canonicalizeNupkg(request){
 assert(request&&Object.keys(request).every(k=>['input','output','expected'].includes(k)),'unknown option');
 const {input,output,expected}=request;assert(expected&&Object.keys(expected).sort().join(',')==='coreProperties,entries','exact inventory profile required');
 assert(expected.coreProperties&&Object.keys(expected.coreProperties).sort().join(',')==='sha256,size'&&validSha(expected.coreProperties.sha256)&&Number.isSafeInteger(expected.coreProperties.size)&&expected.coreProperties.size>0&&expected.coreProperties.size<=262144,'core-properties pin');
 assert(Array.isArray(expected.entries)&&expected.entries.length>0,'entry pins required');
 const pins=new Map();for(const e of expected.entries){assert(e&&Object.keys(e).sort().join(',')==='name,sha256,size'&&canonicalName(e.name)===e.name&&validSha(e.sha256)&&Number.isSafeInteger(e.size)&&e.size>=0,'exact entry pin');assert(!pins.has(e.name)&&e.name!=='_rels/.rels'&&!/^package\/services\/metadata\/core-properties\/[a-f0-9]{32}\.psmdcp$/.test(e.name),'ambiguous inventory');pins.set(e.name,e);}
 for(const name of [manifest,'[Content_Types].xml','_rels/','package/','package/services/','package/services/metadata/',corePrefix])assert(pins.has(name),'required observed OPC member absent');
 const zip=inspectZip(input);assert(zip.entries.length===pins.size+2,'missing/extra OPC members');
 const types=zip.entries.find(e=>e.name==='[Content_Types].xml');assert(types&&types.size<=262144&&types.size===pins.get(types.name).size,'content types bound');const typesRead=await verifyRange({...types,sha256:pins.get(types.name).sha256},{collect:true});validateContentTypes(typesRead.content,pins);
 const cores=zip.entries.filter(e=>new RegExp('^'+corePrefix+'[a-f0-9]{32}\\.psmdcp$').test(e.name)),relationships=zip.entries.filter(e=>e.name==='_rels/.rels');assert(cores.length===1&&relationships.length===1,'one exact core/relationship part required');
 const core=cores[0],rel=relationships[0];assert(core.size===expected.coreProperties.size,'core-properties size mismatch');const cv=await verifyRange({...core,sha256:expected.coreProperties.sha256});
 assert(rel.size<=4096,'relationships bound');const rv=await verifyRange(rel,{collect:true});let oldText;try{oldText=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(rv.content);}catch{throw Error('CANONICAL_NUPKG: malformed relationships UTF8');}
 const ids=[...oldText.matchAll(/ Id="(R[a-f0-9]{16})"/g)].map(m=>m[1]);assert(ids.length===2&&ids[0]!==ids[1]&&oldText===rels(core.name,ids[0],ids[1]),'unrecognized OPC relationship template');
 const canonicalCore=corePrefix+cv.sha256.slice(0,32)+'.psmdcp';
 const canonicalRelationships=Buffer.from(rels(canonicalCore,'R'+hash('manifest\0/'+manifest).slice(0,16),'R'+hash('core-properties\0/'+canonicalCore).slice(0,16)),'utf8');
 const entries=[range(core,cv,canonicalCore),{name:'_rels/.rels',bytes:canonicalRelationships,sha256:hash(canonicalRelationships)}],preserved=[];
 const protectedLauncher = needsProtectedLauncher(output) ? await readProtectedLauncher() : null;
 if (protectedLauncher) assert(pins.has(launcherMember), 'maker launcher missing');
 let launcherReplacement;
 for (const e of zip.entries) {
   if (e === core || e === rel) continue;
   const pin = pins.get(e.name);
   assert(pin && pin.size === e.size, 'unexpected path/size');
   const v = await verifyRange({...e,sha256:pin.sha256});
   if (protectedLauncher && e.name === launcherMember) {
     entries.push(protectedLauncher);
     launcherReplacement = {member:e.name, makerSha256:v.sha256, installedSha256:protectedLauncher.sha256};
   } else {
     entries.push(range(e,v));
     preserved.push({name:e.name,size:e.size,sha256:v.sha256,compressedSha256:v.compressedSha256});
   }
   pins.delete(e.name);
 }
 assert(!pins.size,'missing expected member');
 const result=await writeCanonicalZip({entries,output});return{...result,nupkgPolicy:NUPKG_POLICY,transforms:{oldCorePart:core.name,newCorePart:canonicalCore,oldRelationshipsSha256:rv.sha256,newRelationshipsSha256:hash(canonicalRelationships),corePropertiesSha256:cv.sha256,preserved,...(launcherReplacement?{launcherReplacement}:{})},limits:['Container timestamps are fixed metadata only; no release/signing date is fabricated.','Nuspec, core-property data and application payload match the validated maker inputs. The launcher substitution is recorded when required by the protected update service.','Input raw artifacts remain unchanged; ordinary package policy validation is a required separate prerequisite and successor check.']};
}
