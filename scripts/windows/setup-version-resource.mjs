// Exact Squirrel2.0.1 VERSIONINFO bytes derived from reviewed local maker identity.
// Only this non-executable resource varies; supplier code/other resource pins stay fixed.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { selectedSquirrelPackageIdentity, squirrelPackageName } from './squirrel-package-identity.mjs';
const require=createRequire(import.meta.url);
const {convertVersion}=require('electron-winstaller');
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const need=(ok,message)=>{if(!ok)throw Error('SETUP_VERSION: '+message);};
const align=n=>Math.ceil(n/4)*4;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function block(key,type,valueLength,value=Buffer.alloc(0),children=[]){
 const name=Buffer.from(key+'\0','utf16le'),header=align(6+name.length);
 const size=header+value.length+children.reduce((total,child,index)=>total+(index===children.length-1?child.length:child.bytes.length),0);
 need(size<=65535,'resource block too large');const bytes=Buffer.alloc(align(size));bytes.writeUInt16LE(size,0);bytes.writeUInt16LE(valueLength,2);bytes.writeUInt16LE(type,4);name.copy(bytes,6);value.copy(bytes,header);
 let at=header+value.length;for(let index=0;index<children.length;index++){const child=children[index];child.bytes.copy(bytes,at,0,index===children.length-1?child.length:child.bytes.length);at+=index===children.length-1?child.length:child.bytes.length;}
 return{bytes,length:size};
}
export function expectedSetupVersionResource({version,description,authors,copyright}){
 squirrelPackageName(version);
 for(const value of [description,authors,copyright])need(typeof value==='string'&&value.length>0&&value.length<=256&&!/[\x00-\x1f\x7f]/.test(value),'bounded public version strings');
 const numeric=version.split('-')[0].split('.').map(Number);need(numeric.length===3&&numeric.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=65535),'numeric version component bound');
 const fixed=Buffer.alloc(52),ms=(numeric[0]*65536+numeric[1])>>>0,ls=(numeric[2]*65536)>>>0;
 [0xfeef04bd,0x10000,ms,ls,ms,ls,63,0,0x40004,1,0,0,0].forEach((n,i)=>fixed.writeUInt32LE(n,i*4));
 const releaseVersion=convertVersion(version);
 const values={FileDescription:description,FileVersion:releaseVersion,InternalName:'Setup.exe',LegalCopyright:copyright,
  OriginalFilename:'Setup.exe',ProductName:description,ProductVersion:releaseVersion,SquirrelAwareVersion:'1',CompanyName:authors};
 // The selected Squirrel resource writer uses counted values for updated strings.
 // CompanyName retains its final terminator; all alignment bytes remain zero.
 const strings=Object.entries(values).map(([name,value])=>{const text=name==='CompanyName'?value+'\0':value;return block(name,1,text.length,Buffer.from(text,'utf16le'));});
 const stringInfo=block('StringFileInfo',1,0,Buffer.alloc(0),[block('040904b0',1,0,Buffer.alloc(0),strings)]);
 const translation=Buffer.from([9,4,0xb0,4]);
 const variable=block('VarFileInfo',1,0,Buffer.alloc(0),[block('Translation',0,4,translation)]);
 const root=block('VS_VERSION_INFO',0,52,fixed,[stringInfo,variable]);return root.bytes.subarray(0,root.length);
}
export function selectedSetupVersionResource(){
 const selection=selectedSquirrelPackageIdentity(),file=path.join(ROOT,'apps/desktop/package.json');
 const bytes=fs.readFileSync(file);need(bytes.length>0&&bytes.length<=256*1024,'manifest bound');
 const app=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 const makers=app.config?.muxcodeForge?.makers?.filter(m=>m?.name==='@electron-forge/maker-squirrel');
 need(makers?.length===1,'single fixed maker required');const config=makers[0].config;
 need(config.name==='muse_code_desktop_windows'&&config.exe==='muxcode.exe'&&config.title==='MuxCode','maker identity');
 const resource=expectedSetupVersionResource({version:app.version,description:config.description,authors:config.authors,copyright:config.copyright});
 selection.assertUnchanged();const manifestSha256=sha(bytes);
 return Object.freeze({bytes:resource,sha256:sha(resource),version:app.version,assertUnchanged(){selection.assertUnchanged();need(sha(fs.readFileSync(file))===manifestSha256,'selected maker manifest changed');}});
}

export function deriveSetupVersionProfile(base,resource){
 need(Buffer.isBuffer(resource)&&resource.length>0&&resource.length<=16384&&resource.length%4===0,'version resource bound');
 const profile=JSON.parse(JSON.stringify(base));const index=profile.resources.findIndex(r=>JSON.stringify(r.keys)==='[16,1,1033]');
 need(index>=1&&profile.resources.filter(r=>r.keys[0]===16).length===1,'single pinned version resource');
 const row=profile.resources[index],delta=resource.length-row.size;
 row.size=resource.length;row.sha256=sha(resource);
 for(const following of profile.resources.slice(index+1))following.tailOffset+=delta;
 profile.tailSize+=delta;need(profile.tailSize>0&&profile.tailSize<=262144,'derived resource tail bound');
 return profile;
}
